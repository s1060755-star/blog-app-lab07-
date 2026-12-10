const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27017';
const DB_NAME = 'blog_system';

const client = new MongoClient(MONGO_URL);
let db;

app.use(express.json());
app.use(express.static('public'));

// === Простий in-memory кеш з TTL (Рівень 3) ===
const cache = new Map();
const CACHE_TTL_MS = 30 * 1000;

function getCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function setCache(key, data) {
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

function invalidateCache(prefix = '') {
  for (const key of cache.keys()) {
    if (!prefix || key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
}

// === Допоміжна функція для вкладених коментарів (Рівень 3) ===
function addReplyRecursive(comments, parentId, newReply) {
  for (const c of comments) {
    if (c.comment_id.toString() === parentId) {
      c.replies = c.replies || [];
      c.replies.push(newReply);
      return true;
    }
    if (c.replies && c.replies.length > 0) {
      if (addReplyRecursive(c.replies, parentId, newReply)) return true;
    }
  }
  return false;
}

function moderateRecursive(comments, commentId, status) {
  for (const c of comments) {
    if (c.comment_id.toString() === commentId) {
      c.status = status;
      return true;
    }
    if (c.replies && c.replies.length > 0) {
      if (moderateRecursive(c.replies, commentId, status)) return true;
    }
  }
  return false;
}

// === API Endpoints ===

// 1. Список постів з пагінацією ($facet), пошуком, тегами та геолокацією
app.get('/api/posts', async (req, res) => {
  try {
    const cacheKey = `posts:${req.originalUrl}`;
    const cached = getCache(cacheKey);
    if (cached) {
      return res.json({ ...cached, cached: true });
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 9));
    const search = (req.query.search || '').trim();
    const tagsParam = (req.query.tags || '').trim();
    const categoryId = (req.query.category || '').trim();
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);
    const radiusKm = parseFloat(req.query.radius) || 100;

    const match = { status: 'published' };

    if (search) {
      match.$text = { $search: search };
    }

    if (tagsParam) {
      const tagList = tagsParam.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
      if (tagList.length > 0) {
        match.tags = { $all: tagList };
      }
    }

    if (categoryId && ObjectId.isValid(categoryId)) {
      match['category.category_id'] = new ObjectId(categoryId);
    }

    const pipeline = [];

    // Геопошук ($geoNear має бути першим етапом pipeline)
    if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
      pipeline.push({
        $geoNear: {
          near: { type: 'Point', coordinates: [lng, lat] },
          distanceField: 'distance_meters',
          maxDistance: radiusKm * 1000,
          spherical: true,
          query: match
        }
      });
    } else {
      pipeline.push({ $match: match });
      pipeline.push({
        $sort: search ? { score: { $meta: 'textScore' }, published_at: -1 } : { published_at: -1, _id: -1 }
      });
    }

    pipeline.push({
      $facet: {
        items: [
          { $skip: (page - 1) * limit },
          { $limit: limit }
        ],
        total: [{ $count: 'count' }]
      }
    });

    const [result] = await db.collection('posts').aggregate(pipeline).toArray();
    const totalCount = result.total[0]?.count || 0;

    const payload = {
      items: result.items,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit)
      },
      cached: false
    };

    setCache(cacheKey, payload);
    res.json(payload);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
});

// 2. Отримання одного посту + інкремент переглядів
app.get('/api/posts/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Некоректний ID посту' });
    }
    const post = await db.collection('posts').findOneAndUpdate(
      { _id: new ObjectId(req.params.id) },
      { $inc: { 'statistics.views': 1 } },
      { returnDocument: 'after' }
    );
    if (!post) return res.status(404).json({ error: 'Пост не знайдено' });
    invalidateCache('posts:');
    res.json(post);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 3. Створення нового посту
app.post('/api/posts', async (req, res) => {
  try {
    const { title, content, excerpt, category_id, tags, author_id, lat, lng, city } = req.body;
    if (!title || title.length < 3 || !content || content.length < 100) {
      return res.status(400).json({ error: 'Заголовок (мін. 3 символи) та контент (мін. 100 символів) обов\'язкові' });
    }

    const author = ObjectId.isValid(author_id)
      ? await db.collection('users').findOne({ _id: new ObjectId(author_id) })
      : await db.collection('users').findOne({ role: 'author' });

    const category = ObjectId.isValid(category_id)
      ? await db.collection('categories').findOne({ _id: new ObjectId(category_id) })
      : await db.collection('categories').findOne();

    if (!author || !category) {
      return res.status(400).json({ error: 'Не знайдено автора або категорію' });
    }

    const now = new Date();
    const slugBase = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'post';
    const slug = `${slugBase}-${Date.now()}`;
    const parsedTags = Array.isArray(tags)
      ? tags.map(t => t.trim().toLowerCase()).filter(Boolean)
      : String(tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);

    const newPost = {
      title,
      slug,
      content,
      excerpt: excerpt || content.slice(0, 140) + '...',
      author: {
        user_id: author._id,
        username: author.username,
        avatar_url: author.profile?.avatar_url || ''
      },
      category: {
        category_id: category._id,
        name: category.name
      },
      tags: parsedTags,
      featured_image: `https://picsum.photos/800/400?random=${Math.floor(Math.random() * 1000)}`,
      status: 'published',
      location: {
        type: 'Point',
        coordinates: [parseFloat(lng) || 25.3254, parseFloat(lat) || 50.7472],
        city: city || 'Луцьк'
      },
      versions: [{ version: 1, title, content, edited_at: now, edited_by: author.username }],
      comments: [],
      statistics: { views: 0, likes: 0, dislikes: 0, comments_count: 0 },
      created_at: now,
      updated_at: now,
      published_at: now
    };

    const result = await db.collection('posts').insertOne(newPost);
    invalidateCache();
    res.status(201).json({ ...newPost, _id: result.insertedId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 4. Редагування посту зі збереженням версії (Рівень 3)
app.put('/api/posts/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Некоректний ID' });
    const { title, content, edited_by } = req.body;
    const post = await db.collection('posts').findOne({ _id: new ObjectId(req.params.id) });
    if (!post) return res.status(404).json({ error: 'Пост не знайдено' });

    const nextVersion = (post.versions?.length || 0) + 1;
    const newVersionEntry = {
      version: nextVersion,
      title: title || post.title,
      content: content || post.content,
      edited_at: new Date(),
      edited_by: edited_by || post.author.username
    };

    const updated = await db.collection('posts').findOneAndUpdate(
      { _id: post._id },
      {
        $set: {
          title: newVersionEntry.title,
          content: newVersionEntry.content,
          updated_at: new Date()
        },
        $push: { versions: newVersionEntry }
      },
      { returnDocument: 'after' }
    );
    invalidateCache();
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 5. Лайк / дизлайк посту (Рівень 2)
app.post('/api/posts/:id/react', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Некоректний ID' });
    const field = req.body.type === 'dislike' ? 'statistics.dislikes' : 'statistics.likes';
    const updated = await db.collection('posts').findOneAndUpdate(
      { _id: new ObjectId(req.params.id) },
      { $inc: { [field]: 1 } },
      { returnDocument: 'after' }
    );
    if (!updated) return res.status(404).json({ error: 'Пост не знайдено' });
    invalidateCache();
    res.json(updated.statistics);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 6. Додавання коментаря або вкладеної відповіді + сповіщення автору (Рівні 2-3)
app.post('/api/posts/:id/comments', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Некоректний ID' });
    const { username, text, parent_comment_id } = req.body;
    if (!text || !username) return res.status(400).json({ error: 'Ім\'я та текст коментаря обов\'язкові' });

    const post = await db.collection('posts').findOne({ _id: new ObjectId(req.params.id) });
    if (!post) return res.status(404).json({ error: 'Пост не знайдено' });

    const newComment = {
      comment_id: new ObjectId(),
      author: { user_id: new ObjectId(), username },
      text,
      created_at: new Date(),
      status: 'pending',
      likes: 0,
      replies: []
    };

    if (parent_comment_id) {
      const comments = post.comments || [];
      const inserted = addReplyRecursive(comments, parent_comment_id, newComment);
      if (!inserted) return res.status(404).json({ error: 'Батьківський коментар не знайдено' });

      await db.collection('posts').updateOne(
        { _id: post._id },
        { $set: { comments }, $inc: { 'statistics.comments_count': 1 } }
      );
    } else {
      await db.collection('posts').updateOne(
        { _id: post._id },
        { $push: { comments: newComment }, $inc: { 'statistics.comments_count': 1 } }
      );
    }

    // Створення сповіщення для автора посту
    await db.collection('notifications').insertOne({
      author_id: post.author.user_id,
      post_id: post._id,
      post_title: post.title,
      comment_id: newComment.comment_id,
      from_username: username,
      message: `${username} залишив(ла) коментар до "${post.title}"`,
      is_read: false,
      created_at: new Date()
    });

    invalidateCache();
    res.status(201).json(newComment);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 7. Модерація коментарів (Рівень 2)
app.patch('/api/posts/:id/comments/:commentId/moderate', async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'Некоректний статус модерації' });
    }
    const post = await db.collection('posts').findOne({ _id: new ObjectId(req.params.id) });
    if (!post) return res.status(404).json({ error: 'Пост не знайдено' });

    const comments = post.comments || [];
    if (!moderateRecursive(comments, req.params.commentId, status)) {
      return res.status(404).json({ error: 'Коментар не знайдено' });
    }

    await db.collection('posts').updateOne({ _id: post._id }, { $set: { comments } });
    invalidateCache();
    res.json({ status });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 8. Сповіщення для авторів (Рівень 3)
app.get('/api/notifications', async (req, res) => {
  try {
    const items = await db.collection('notifications')
      .find({})
      .sort({ created_at: -1 })
      .limit(20)
      .toArray();
    res.json(items);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 9. Аналітична панель (Рівень 1 + Рівень 3)
app.get('/api/analytics', async (req, res) => {
  try {
    const cached = getCache('analytics');
    if (cached) return res.json({ ...cached, cached: true });

    const [topAuthors, popularCategories, commentsStats, topTags] = await Promise.all([
      db.collection('posts').aggregate([
        { $match: { status: 'published' } },
        {
          $group: {
            _id: '$author.user_id',
            username: { $first: '$author.username' },
            posts_count: { $sum: 1 },
            total_views: { $sum: '$statistics.views' }
          }
        },
        { $sort: { posts_count: -1 } },
        { $limit: 10 }
      ]).toArray(),
      db.collection('posts').aggregate([
        { $match: { status: 'published' } },
        {
          $group: {
            _id: '$category.category_id',
            category_name: { $first: '$category.name' },
            posts_count: { $sum: 1 },
            total_views: { $sum: '$statistics.views' }
          }
        },
        { $sort: { posts_count: -1 } }
      ]).toArray(),
      db.collection('posts').aggregate([
        { $match: { status: 'published' } },
        {
          $group: {
            _id: null,
            total_posts: { $sum: 1 },
            total_comments: { $sum: '$statistics.comments_count' },
            avg_comments_per_post: { $avg: '$statistics.comments_count' }
          }
        }
      ]).toArray(),
      db.collection('posts').aggregate([
        { $match: { status: 'published' } },
        { $unwind: '$tags' },
        { $group: { _id: '$tags', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 }
      ]).toArray()
    ]);

    const payload = {
      topAuthors,
      popularCategories,
      commentsStats: commentsStats[0] || { total_posts: 0, total_comments: 0, avg_comments_per_post: 0 },
      topTags,
      cached: false
    };
    setCache('analytics', payload);
    res.json(payload);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 10. Довідник категорій
app.get('/api/categories', async (req, res) => {
  try {
    const categories = await db.collection('categories').find().sort({ name: 1 }).toArray();
    res.json(categories);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

client.connect().then(() => {
  db = client.db(DB_NAME);
  app.listen(PORT, () => {
    console.log(`Сервер запущено: http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error('Помилка підключення до MongoDB:', err);
  process.exit(1);
});
