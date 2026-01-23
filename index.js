import express from 'express';
import pg from 'pg';
import cron from 'node-cron';
import cors from 'cors';

const { Pool } = pg;
const app = express();
const PORT = process.env.PORT || 3001;

// Enable CORS for all origins
app.use(cors());

// Database connection
const pool = new Pool({
  host: process.env.PGHOST,
  port: process.env.PGPORT || 5432,
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// Create table on startup
async function initDatabase() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classbento_classes (
        id SERIAL PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        url VARCHAR(500) UNIQUE NOT NULL,
        location VARCHAR(100),
        price INTEGER,
        rating DECIMAL(2,1),
        review_count INTEGER,
        schedule VARCHAR(100),
        image_url VARCHAR(500),
        scraped_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_location ON classbento_classes(location);
      CREATE INDEX IF NOT EXISTS idx_price ON classbento_classes(price);
      CREATE INDEX IF NOT EXISTS idx_rating ON classbento_classes(rating);
    `);
    
    console.log('✓ Database initialized');
  } catch (error) {
    console.error('Database init error:', error.message);
  }
}

// Sync data from Cloudflare Worker
async function syncData() {
  console.log('🔄 Starting sync...');
  
  try {
    const workerUrl = process.env.CLOUDFLARE_WORKER_URL || 'https://classbento-scraper.felixhugmun.workers.dev/manchester';
    const response = await fetch(workerUrl);
    const data = await response.json();
    
    if (!data.success || !data.classes) {
      throw new Error('Failed to fetch classes');
    }
    
    let inserted = 0;
    let updated = 0;
    
    for (const classItem of data.classes) {
      const query = `
        INSERT INTO classbento_classes (
          title, url, location, price, rating, review_count, schedule, image_url, scraped_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
        ON CONFLICT (url) DO UPDATE SET
          title = EXCLUDED.title,
          location = EXCLUDED.location,
          price = EXCLUDED.price,
          rating = EXCLUDED.rating,
          review_count = EXCLUDED.review_count,
          schedule = EXCLUDED.schedule,
          image_url = EXCLUDED.image_url,
          updated_at = NOW()
        RETURNING (xmax = 0) AS inserted
      `;
      
      const values = [
        classItem.title,
        classItem.url,
        classItem.location,
        classItem.price,
        classItem.rating,
        classItem.reviewCount,
        classItem.schedule,
        classItem.image
      ];
      
      const result = await pool.query(query, values);
      
      if (result.rows[0].inserted) {
        inserted++;
      } else {
        updated++;
      }
    }
    
    console.log(`✅ Sync complete: ${inserted} inserted, ${updated} updated`);
    return { inserted, updated, total: data.classes.length };
    
  } catch (error) {
    console.error('❌ Sync failed:', error.message);
    throw error;
  }
}

// API Endpoints
app.get('/', (req, res) => {
  res.json({
    service: 'ClassBento DB Sync',
    status: 'running',
    endpoints: {
      '/sync': 'Trigger manual sync',
      '/classes': 'Get all Manchester classes',
      '/health': 'Check service health'
    }
  });
});

app.get('/sync', async (req, res) => {
  try {
    const result = await syncData();
    res.json({
      success: true,
      ...result,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

app.get('/classes', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT * FROM classbento_classes 
      WHERE location LIKE '%Manchester%'
      ORDER BY rating DESC, review_count DESC
    `);
    
    res.json({
      success: true,
      count: result.rows.length,
      classes: result.rows
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT NOW()');
    const result = await pool.query('SELECT COUNT(*) FROM classbento_classes');
    
    res.json({
      status: 'ok',
      database: 'connected',
      classesCount: parseInt(result.rows[0].count),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({
      status: 'error',
      error: error.message
    });
  }
});

// Start server
app.listen(PORT, async () => {
  console.log(`🚀 DB Sync service running on port ${PORT}`);
  await initDatabase();
  
  // Schedule sync every 6 hours
  cron.schedule('0 */6 * * *', async () => {
    console.log('⏰ Scheduled sync triggered');
    try {
      await syncData();
    } catch (error) {
      console.error('Scheduled sync failed:', error.message);
    }
  });
  
  console.log('✅ Scheduler active: Syncing every 6 hours');
  
  // Run initial sync
  setTimeout(() => {
    console.log('🔄 Running initial sync...');
    syncData().catch(console.error);
  }, 5000);
});
