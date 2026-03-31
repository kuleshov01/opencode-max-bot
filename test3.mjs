import('dotenv').then(async (dotenv) => {
  dotenv.config();
  const { Bot } = await import('@maxhub/max-bot-api');
  const { config } = await import('./dist/config.js');
  
  console.log('Token:', config.max.token);
  console.log('Allowed user:', config.max.allowedUserId);
  
  const bot = new Bot(config.max.token);
  
  bot.on('message_created', (ctx) => {
    console.log('=== MESSAGE RECEIVED ===');
    console.log('From user:', ctx.message.from?.userId, ctx.message.from?.peerId);
    console.log('Chat:', ctx.message.chat);
    console.log('Recipient:', ctx.message.recipient);
    console.log('Text:', ctx.message.body.text);
  });
  
  bot.catch((err) => {
    console.error('ERROR:', err.message);
  });
  
  console.log('Starting bot...');
  await bot.start();
  console.log('Bot started. Send a message to the bot now.');
});
