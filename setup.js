// Скрипт ініціалізації бази даних blog_system для mongosh
// Запуск: mongosh < scripts/setup.js

const dbName = "blog_system";
db = db.getSiblingDB(dbName);

// Очищення попередніх колекцій для чистого запуску
db.users.drop();
db.categories.drop();
db.posts.drop();
db.notifications.drop();

print("=== 1. Створення колекцій з JSON Schema валідацією ===");

db.createCollection("users", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["username", "email", "password_hash", "role", "created_at"],
      properties: {
        username: {
          bsonType: "string",
          minLength: 3,
          maxLength: 30,
          description: "Ім'я користувача має бути рядком від 3 до 30 символів"
        },
        email: {
          bsonType: "string",
          pattern: "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$",
          description: "Коректний формат email"
        },
        password_hash: {
          bsonType: "string",
          minLength: 60,
          description: "Хеш пароля обов'язковий (мінімум 60 символів)"
        },
        role: {
          enum: ["admin", "author", "reader"],
          description: "Роль: admin, author або reader"
        },
        status: {
          enum: ["active", "suspended", "deleted"]
        },
        created_at: {
          bsonType: "date"
        }
      }
    }
  }
});

db.createCollection("categories", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["name", "slug", "created_at"],
      properties: {
        name: { bsonType: "string", minLength: 2, maxLength: 50 },
        slug: { bsonType: "string", pattern: "^[a-z0-9-]+$" },
        created_at: { bsonType: "date" }
      }
    }
  }
});

db.createCollection("posts", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["title", "content", "author", "created_at", "status"],
      properties: {
        title: { bsonType: "string", minLength: 3, maxLength: 200 },
        slug: { bsonType: "string", pattern: "^[a-z0-9-]+$" },
        content: { bsonType: "string", minLength: 100 },
        author: {
          bsonType: "object",
          required: ["user_id", "username"],
          properties: {
            user_id: { bsonType: "objectId" },
            username: { bsonType: "string" }
          }
        },
        status: { enum: ["draft", "published", "archived"] },
        created_at: { bsonType: "date" },
        location: {
          bsonType: "object",
          properties: {
            type: { enum: ["Point"] },
            coordinates: {
              bsonType: "array",
              minItems: 2,
              maxItems: 2
            }
          }
        }
      }
    }
  }
});

db.createCollection("notifications", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["author_id", "post_id", "message", "is_read", "created_at"],
      properties: {
        author_id: { bsonType: "objectId" },
        post_id: { bsonType: "objectId" },
        message: { bsonType: "string", minLength: 1 },
        is_read: { bsonType: "bool" },
        created_at: { bsonType: "date" }
      }
    }
  }
});

print("=== 2. Створення індексів ===");

// Users
db.users.createIndex({ username: 1 }, { unique: true });
db.users.createIndex({ email: 1 }, { unique: true });
db.users.createIndex({ created_at: -1 });

// Categories
db.categories.createIndex({ slug: 1 }, { unique: true });
db.categories.createIndex({ name: 1 }, { unique: true });

// Posts
db.posts.createIndex({ slug: 1 }, { unique: true });
db.posts.createIndex({ "author.user_id": 1, created_at: -1 });
db.posts.createIndex({ "category.category_id": 1, status: 1 });
db.posts.createIndex({ status: 1, published_at: -1 });
db.posts.createIndex({ tags: 1 });
db.posts.createIndex(
  { title: "text", content: "text", excerpt: "text" },
  { default_language: "none" }
);
// Геопросторовий індекс (Рівень 3)
db.posts.createIndex({ location: "2dsphere" });

// Notifications
db.notifications.createIndex({ author_id: 1, is_read: 1, created_at: -1 });

print("=== 3. Заповнення реалістичними даними ===");

// 20 користувачів
const roles = ["admin", "author", "reader"];
const users = [];
for (let i = 0; i < 20; i++) {
  users.push({
    username: `user${i + 1}`,
    email: `user${i + 1}@blog.com`,
    password_hash: "$2b$10$" + "x".repeat(53),
    role: roles[i % roles.length],
    profile: {
      full_name: `Користувач ${i + 1}`,
      bio: `Профіль учасника блог-спільноти #${i + 1}`,
      avatar_url: `https://api.dicebear.com/9.x/avataaars/svg?seed=${i + 1}`,
      website: i % 3 === 0 ? `https://user${i + 1}.example.com` : null
    },
    statistics: { posts_count: 0, comments_count: 0 },
    created_at: new Date(Date.now() - Math.random() * 365 * 24 * 60 * 60 * 1000),
    last_login: new Date(),
    status: "active"
  });
}
db.users.insertMany(users);
const allUsers = db.users.find().toArray();
const authors = db.users.find({ role: "author" }).toArray();

// 10 категорій
const categoriesData = [
  { name: "Веброзробка", slug: "web-development", description: "Статті про фронтенд та бекенд" },
  { name: "Мобільні додатки", slug: "mobile-apps", description: "Розробка під iOS та Android" },
  { name: "Бази даних", slug: "databases", description: "NoSQL, MongoDB, PostgreSQL" },
  { name: "DevOps", slug: "devops", description: "Docker, Kubernetes, CI/CD" },
  { name: "Штучний інтелект", slug: "ai", description: "Машинне навчання та LLM" },
  { name: "Хмарні технології", slug: "cloud", description: "AWS, GCP, Azure" },
  { name: "Безпека", slug: "security", description: "Кібербезпека та захист даних" },
  { name: "UX/UI", slug: "ux-ui", description: "Проєктування інтерфейсів" },
  { name: "Архітектура ПЗ", slug: "architecture", description: "Патерни та мікросервіси" },
  { name: "Тестування", slug: "testing", description: "QA, автотести та продуктивність" }
].map(c => ({ ...c, created_at: new Date(), statistics: { posts_count: 0 } }));

db.categories.insertMany(categoriesData);
const categoryDocs = db.categories.find().toArray();

// Міста України для геолокації постів (longitude, latitude)
const cities = [
  { city: "Луцьк", coords: [25.3254, 50.7472] },
  { city: "Київ", coords: [30.5234, 50.4501] },
  { city: "Львів", coords: [24.0297, 49.8397] },
  { city: "Одеса", coords: [30.7233, 46.4825] },
  { city: "Харків", coords: [36.2304, 49.9935] }
];

const tagsPool = [
  "javascript", "python", "mongodb", "react", "nodejs",
  "docker", "kubernetes", "aws", "typescript", "nosql"
];

const topicTitles = [
  "Оптимізація індексів у MongoDB",
  "Побудова REST API на Express.js",
  "Агрегаційні конвеєри на практиці",
  "Порівняння NoSQL та SQL систем",
  "Контейнеризація мікросервісів з Docker",
  "Асинхронне програмування в Node.js",
  "Геопросторові запити в документних БД",
  "Кешування запитів для високонавантажених систем",
  "Модерація контенту в реальному часі",
  "Патерни проєктування документних схем"
];

// 55 постів (мінімум 50)
const posts = [];
for (let i = 0; i < 55; i++) {
  const author = authors[i % authors.length];
  const category = categoryDocs[i % categoryDocs.length];
  const cityInfo = cities[i % cities.length];
  const postTags = [];
  const tagsCount = (i % 3) + 2;
  for (let j = 0; j < tagsCount; j++) {
    const t = tagsPool[(i + j) % tagsPool.length];
    if (!postTags.includes(t)) postTags.push(t);
  }

  const createdDate = new Date(Date.now() - Math.floor(Math.random() * 180) * 24 * 60 * 60 * 1000);
  const title = `${topicTitles[i % topicTitles.length]} (Частина ${Math.floor(i / 10) + 1})`;
  const content = `Детальний технічний розбір теми "${title}". У статті розглядаються архітектурні рішення, патерни зберігання даних, індексування, кешування та практичні приклади реалізації в сучасних вебзастосунках на базі MongoDB та Node.js. Автор ділиться досвідом проєктування у місті ${cityInfo.city}.`;

  posts.push({
    title,
    slug: `article-${i + 1}-nosql-guide`,
    content,
    excerpt: `Короткий огляд статті "${title}" — ключові ідеї та приклади коду.`,
    author: {
      user_id: author._id,
      username: author.username,
      avatar_url: author.profile.avatar_url
    },
    category: {
      category_id: category._id,
      name: category.name
    },
    tags: postTags,
    featured_image: `https://picsum.photos/800/400?random=${i + 1}`,
    status: "published",
    location: {
      type: "Point",
      coordinates: cityInfo.coords,
      city: cityInfo.city
    },
    versions: [
      {
        version: 1,
        title,
        content,
        edited_at: createdDate,
        edited_by: author.username
      }
    ],
    comments: [],
    statistics: {
      views: Math.floor(Math.random() * 1000) + 50,
      likes: Math.floor(Math.random() * 120),
      dislikes: Math.floor(Math.random() * 15),
      comments_count: 0
    },
    created_at: createdDate,
    updated_at: createdDate,
    published_at: createdDate
  });
}

db.posts.insertMany(posts);

// Генерація 5–7 коментарів на пост (~330 коментарів, мінімум 200)
const allPosts = db.posts.find().toArray();
const commentStatuses = ["approved", "approved", "approved", "pending", "rejected"];
const notifications = [];

allPosts.forEach((post, postIdx) => {
  const commentsCount = 5 + (postIdx % 3); // 5..7 коментарів
  const comments = [];

  for (let i = 0; i < commentsCount; i++) {
    const commentAuthor = allUsers[(postIdx + i) % allUsers.length];
    const status = commentStatuses[(postIdx + i) % commentStatuses.length];
    const commentId = new ObjectId();
    const commentDate = new Date(post.created_at.getTime() + (i + 1) * 3600 * 1000);

    // Вкладена відповідь на кожен другий коментар (Рівень 3)
    const replies = i % 2 === 0 ? [
      {
        comment_id: new ObjectId(),
        author: {
          user_id: post.author.user_id,
          username: post.author.username
        },
        text: "Дякую за відгук! Радий, що матеріал був корисним.",
        created_at: new Date(commentDate.getTime() + 1800 * 1000),
        status: "approved",
        likes: 2,
        replies: []
      }
    ] : [];

    comments.push({
      comment_id: commentId,
      author: {
        user_id: commentAuthor._id,
        username: commentAuthor.username
      },
      text: `Коментар #${i + 1} до статті "${post.title}". Дуже корисний практичний приклад!`,
      created_at: commentDate,
      status,
      likes: Math.floor(Math.random() * 15),
      replies
    });

    notifications.push({
      author_id: post.author.user_id,
      post_id: post._id,
      post_title: post.title,
      comment_id: commentId,
      from_username: commentAuthor.username,
      message: `${commentAuthor.username} залишив(ла) коментар до "${post.title}"`,
      is_read: i > 0,
      created_at: commentDate
    });
  }

  db.posts.updateOne(
    { _id: post._id },
    {
      $set: { comments },
      $inc: { "statistics.comments_count": comments.length }
    }
  );
});

db.notifications.insertMany(notifications);

print("=== 4. Перевірка кількості документів ===");
print("Users:", db.users.countDocuments());
print("Categories:", db.categories.countDocuments());
print("Posts:", db.posts.countDocuments());
print("Notifications:", db.notifications.countDocuments());

print("=== 5. Агрегаційні запити ===");

print("--- Топ 10 авторів за кількістю постів ---");
printjson(db.posts.aggregate([
  { $match: { status: "published" } },
  {
    $group: {
      _id: "$author.user_id",
      username: { $first: "$author.username" },
      posts_count: { $sum: 1 },
      total_views: { $sum: "$statistics.views" },
      total_likes: { $sum: "$statistics.likes" }
    }
  },
  { $sort: { posts_count: -1 } },
  { $limit: 10 },
  {
    $project: {
      _id: 0,
      author_id: "$_id",
      username: 1,
      posts_count: 1,
      total_views: 1,
      total_likes: 1,
      avg_views_per_post: { $round: [{ $divide: ["$total_views", "$posts_count"] }, 1] }
    }
  }
]).toArray());

print("--- Популярні категорії ---");
printjson(db.posts.aggregate([
  { $match: { status: "published" } },
  {
    $group: {
      _id: "$category.category_id",
      category_name: { $first: "$category.name" },
      posts_count: { $sum: 1 },
      total_views: { $sum: "$statistics.views" },
      avg_likes: { $avg: "$statistics.likes" }
    }
  },
  { $sort: { posts_count: -1 } },
  {
    $project: {
      _id: 0,
      category_name: 1,
      posts_count: 1,
      total_views: 1,
      avg_likes: { $round: ["$avg_likes", 2] }
    }
  }
]).toArray());

print("--- Статистика коментарів ---");
printjson(db.posts.aggregate([
  { $match: { status: "published" } },
  {
    $group: {
      _id: null,
      total_posts: { $sum: 1 },
      total_comments: { $sum: "$statistics.comments_count" },
      avg_comments_per_post: { $avg: "$statistics.comments_count" },
      max_comments: { $max: "$statistics.comments_count" }
    }
  },
  {
    $project: {
      _id: 0,
      total_posts: 1,
      total_comments: 1,
      avg_comments_per_post: { $round: ["$avg_comments_per_post", 2] },
      max_comments: 1
    }
  }
]).toArray());
