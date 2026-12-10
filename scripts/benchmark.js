// Скрипт вимірювання продуктивності запитів у MongoDB (Рівень 3)
// Запуск: node scripts/benchmark.js

const { MongoClient } = require('mongodb');

const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27017';
const DB_NAME = 'blog_system';

async function measure(label, fn, iterations = 20) {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    await fn();
  }
  const totalMs = performance.now() - start;
  console.log(`${label}: ${(totalMs / iterations).toFixed(2)} ms (середнє за ${iterations} запусків)`);
}

async function run() {
  const client = new MongoClient(MONGO_URL);
  await client.connect();
  const db = client.db(DB_NAME);
  const posts = db.collection('posts');

  console.log('=== Бенчмарк продуктивності MongoDB ===');
  await measure('1. Вибірка 10 останніх постів з коментарями (без JOIN)', () =>
    posts.find({ status: 'published' }).sort({ published_at: -1 }).limit(10).toArray()
  );

  await measure('2. Пошук за множинними тегами ($all)', () =>
    posts.find({ tags: { $all: ['mongodb', 'nosql'] } }).toArray()
  );

  await measure('3. Повнотекстовий пошук ($text)', () =>
    posts.find({ $text: { $search: 'MongoDB індекс' } }).toArray()
  );

  await measure('4. Агрегація топ-10 авторів', () =>
    posts.aggregate([
      { $match: { status: 'published' } },
      { $group: { _id: '$author.user_id', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 }
    ]).toArray()
  );

  await client.close();
}

run().catch(console.error);
