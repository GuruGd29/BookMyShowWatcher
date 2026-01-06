require('dotenv').config();
const Groq = require('groq-sdk');
const TelegramBot = require('node-telegram-bot-api');
const { chromium } = require('playwright');

const CONFIG = {
  groqApiKey: process.env.GROQ_API_KEY,
  telegramToken: process.env.TELEGRAM_BOT_TOKEN,
  telegramChatId: process.env.TELEGRAM_CHAT_ID,
  checkInterval: parseInt(process.env.CHECK_INTERVAL) || 10000,
  notificationInterval: parseInt(process.env.NOTIFICATION_INTERVAL) || 600000,
  movieUrl: process.env.MOVIE_URL,
  movieName: process.env.MOVIE_NAME || 'Jana Nayagan',
  movieLocation: process.env.MOVIE_LOCATION || 'Mannargudi'
};


const groq = new Groq({
  apiKey: CONFIG.groqApiKey,
});


const bot = new TelegramBot(CONFIG.telegramToken, { polling: false });


let bookingStatus = 'unknown';
let checkCount = 0;
let lastNotificationTime = null;
let browser = null;
let context = null;


function log(message, type = 'INFO') {
  const timestamp = new Date().toLocaleString();
  const emoji = {
    INFO: 'ℹ️',
    SUCCESS: '✅',
    ERROR: '❌',
    ALERT: '🎉',
    WARNING: '⚠️'
  }[type] || 'ℹ️';
  
  console.log(`[${timestamp}] ${emoji} ${type}: ${message}`);
}


async function sendTelegramNotification(message, options = {}) {
  try {
    await bot.sendMessage(CONFIG.telegramChatId, message, {
      parse_mode: 'HTML',
      disable_web_page_preview: false,
      ...options
    });
    log('Telegram notification sent successfully!', 'SUCCESS');
    lastNotificationTime = new Date();
  } catch (error) {
    log(`Failed to send Telegram message: ${error.message}`, 'ERROR');
    console.error(error);
  }
}

// Send booking alert with inline button
async function sendBookingAlert(result) {
  const message = `
🎬 <b>BOOKING NOW OPEN!</b> 🎬

🎥 <b>${CONFIG.movieName}</b>
📍 ${CONFIG.movieLocation}

✅ <b>Status:</b> ${result.status}

📝 <b>Details:</b>
${result.details}

⏰ <b>Detected at:</b> ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}

👉 Click the button below to book now!
`;

  const options = {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: '🎟️ Book Tickets Now',
            url: CONFIG.movieUrl
          }
        ]
      ]
    }
  };

  await sendTelegramNotification(message, options);
}

// Send status update
async function sendStatusUpdate(result) {
  const message = `
📊 <b>Status Update</b>

🎥 ${CONFIG.movieName} - ${CONFIG.movieLocation}

⏱️ Check #${checkCount}
🔍 <b>Status:</b> ${result.status}

${result.details}

⏰ ${new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}
`;

  await sendTelegramNotification(message);
}

// Initialize browser
async function initBrowser() {
  if (!browser) {
    log('Launching browser...', 'INFO');
    browser = await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--disable-gpu'
      ]
    });
    
    context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      viewport: { width: 1920, height: 1080 },
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata'
    });
    
    log('Browser launched successfully', 'SUCCESS');
  }
}

// Fetch page content using Playwright
async function fetchPageContent() {
  try {
    await initBrowser();
    
    const page = await context.newPage();
    
    log('Navigating to BookMyShow...', 'INFO');
    
    // Navigate to the page with extended timeout
    await page.goto(CONFIG.movieUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    });
    
    // Wait a bit for dynamic content to load
    await page.waitForTimeout(3000);
    
    // Extract text content from the page
    const pageText = await page.evaluate(() => {
      // Remove script and style elements
      const scripts = document.querySelectorAll('script, style, noscript');
      scripts.forEach(el => el.remove());
      
      // Get body text
      return document.body.innerText;
    });
    
    await page.close();
    
    log('Page content extracted successfully', 'SUCCESS');
    return pageText;
    
  } catch (error) {
    log(`Failed to fetch page: ${error.message}`, 'ERROR');
    
    // Try to restart browser on error
    if (browser) {
      try {
        await browser.close();
      } catch (e) {
        // Ignore errors during cleanup
      }
      browser = null;
      context = null;
    }
    
    return null;
  }
}

// Check booking status using Claude
async function checkBookingStatus() {
  checkCount++;
  log(`Check #${checkCount} - Checking booking status...`, 'INFO');

  try {
    const pageContent = await fetchPageContent();
    
    if (!pageContent) {
      log('Could not fetch page content', 'ERROR');
      return;
    }

    // Trim content to fit API limits
    const pageText = pageContent
      .replace(/\s+/g, ' ')
      .trim()
      .substring(0, 8000);

    log('Page fetched successfully, analyzing with AI...', 'INFO');

    // Use Groq to analyze the page
    const message = await groq.chat.completions.create({
      model: 'llama-3.1-8b-instant',
      max_tokens: 1000,
      messages: [{
        role: 'user',
        content: `Analyze this BookMyShow movie page content and determine if ticket booking is currently open.

URL: ${CONFIG.movieUrl}
Movie: ${CONFIG.movieName}
Location: ${CONFIG.movieLocation}

Page content:
${pageText}

Look for indicators like:
- "Book tickets" buttons
- Showtime listings
- "Coming soon" or "Notify me" buttons
- Any text about ticket availability

Respond with ONLY a JSON object (no markdown, no extra text):
{
  "bookingOpen": true or false,
  "status": "one line status like 'Booking open with 5 shows' or 'Coming soon'",
  "details": "brief details about what you found - showtimes, dates, or why booking isn't open yet"
}`
      }]
    });

    // Parse Groq's response
    let responseText = '';
    if (message.choices && message.choices.length > 0) {
      responseText = message.choices[0].message.content;
    }

    const cleanResponse = responseText
      .replace(/```json\n?/g, '')
      .replace(/```\n?/g, '')
      .trim();
    
    log('AI Analysis complete', 'INFO');
    
    const result = JSON.parse(cleanResponse);

    const previousStatus = bookingStatus;
    const newStatus = result.bookingOpen ? 'open' : 'closed';
    bookingStatus = newStatus;

    // Log the result
    log(`Status: ${result.status}`, 'INFO');
    log(`Details: ${result.details}`, 'INFO');
    log(`Booking Open: ${result.bookingOpen}`, result.bookingOpen ? 'SUCCESS' : 'INFO');

    // Send alert if booking just opened
    if (newStatus === 'open' && previousStatus !== 'open') {
      log('🎬 BOOKING IS NOW OPEN! Sending alert...', 'ALERT');
      await sendBookingAlert(result);
    }
    
    // Send notification every 10 minutes regardless of status
    if (!lastNotificationTime || 
        (Date.now() - lastNotificationTime.getTime()) > CONFIG.notificationInterval) {
      log('Sending 10-minute status update...', 'INFO');
      await sendStatusUpdate(result);
    }

  } catch (error) {
    log(`Error during check: ${error.message}`, 'ERROR');
    console.error(error);
    
    // Send error notification if repeated failures
    if (checkCount % 5 === 0) {
      await sendTelegramNotification(`
⚠️ <b>Watcher Error</b>

There have been issues checking the booking status.

Error: ${error.message}

The watcher is still running and will keep trying.
`);
    }
  }
}

// Test Telegram connection
async function testTelegram() {
  try {
    await bot.sendMessage(CONFIG.telegramChatId, `
✅ <b>Watcher Started Successfully!</b>

🎬 Monitoring: ${CONFIG.movieName}
📍 Location: ${CONFIG.movieLocation}
⏱️ Check interval: ${CONFIG.checkInterval / 1000} seconds

I'll notify you immediately when booking opens! 🎟️
`, {
      parse_mode: 'HTML'
    });
    log('Telegram connection verified successfully', 'SUCCESS');
    return true;
  } catch (error) {
    log('Failed to connect to Telegram', 'ERROR');
    log(error.message, 'ERROR');
    return false;
  }
}

// Start the watcher
async function startWatcher() {
  console.log('\n' + '='.repeat(70));
  console.log('🎬  BookMyShow Ticket Watcher with Playwright & Telegram  🎬');
  console.log('='.repeat(70) + '\n');
  
  log(`Movie: ${CONFIG.movieName}`, 'INFO');
  log(`Location: ${CONFIG.movieLocation}`, 'INFO');
  log(`URL: ${CONFIG.movieUrl}`, 'INFO');
  log(`Check interval: ${CONFIG.checkInterval / 1000} seconds`, 'INFO');
  log(`Telegram Chat ID: ${CONFIG.telegramChatId}`, 'INFO');
  
  console.log('\n' + '='.repeat(70) + '\n');

  // Test Telegram connection
  const telegramOk = await testTelegram();
  if (!telegramOk) {
    log('Cannot proceed without Telegram connection. Check your bot token and chat ID.', 'ERROR');
    return;
  }

  console.log('\n' + '-'.repeat(70) + '\n');

  // Initialize browser
  await initBrowser();

  // Run first check immediately
  await checkBookingStatus();

  // Schedule subsequent checks
  setInterval(async () => {
    await checkBookingStatus();
  }, CONFIG.checkInterval);
}

// Handle graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n\n' + '='.repeat(70));
  log('Watcher stopped by user', 'WARNING');
  log(`Total checks performed: ${checkCount}`, 'INFO');
  
  try {
    await bot.sendMessage(CONFIG.telegramChatId, `
⏹️ <b>Watcher Stopped</b>

Total checks performed: ${checkCount}
Stopped at: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
`, {
      parse_mode: 'HTML'
    });
  } catch (error) {
    // Ignore errors during shutdown
  }
  
  // Close browser
  if (browser) {
    log('Closing browser...', 'INFO');
    await browser.close();
  }
  
  console.log('='.repeat(70) + '\n');
  process.exit(0);
});

// Handle errors
process.on('unhandledRejection', (error) => {
  log('Unhandled error occurred', 'ERROR');
  console.error(error);
});

// Start the application
startWatcher().catch(error => {
  log('Failed to start watcher', 'ERROR');
  console.error(error);
  process.exit(1);
});