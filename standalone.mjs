import('dotenv').then(async (dotenv) => {
  dotenv.config();
  const { Bot } = await import('@maxhub/max-bot-api');
  
  const bot = new Bot(process.env.MAX_BOT_TOKEN, {
    client: { baseUrl: 'https://platform-api.max.ru' }
  });
  
  console.log('=== STANDALONE TEST BOT ===');
  
  bot.on('message_created', async (ctx) => {
    console.log('>>> MESSAGE:', ctx.message.body.text);
    const chatId = ctx.message.recipient.chat_id;
    await bot.api.sendMessageToChat(chatId, 'STANDALONE WORKS!');
    console.log('>>> SENT');
  });
  
  bot.catch(e => console.error('>>> ERROR:', e.message));
  
  await bot.start();
  console.log('Started - send /test');
  
  setTimeout(() => process.exit(0), 120000);
});
