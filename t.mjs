import('dotenv').then(async (dotenv) => {
  dotenv.config();
  const { Bot } = await import('@maxhub/max-bot-api');
  
  const bot = new Bot(process.env.MAX_BOT_TOKEN, {
    client: { baseUrl: 'https://platform-api.max.ru' }
  });
  
  console.log('TEST BOT STARTED');
  
  bot.on('message_created', async (ctx) => {
    console.log('GOT:', ctx.message.body.text);
    const chatId = ctx.message.recipient.chat_id;
    await bot.api.sendMessageToChat(chatId, 'OK: ' + ctx.message.body.text);
    console.log('SENT');
  });
  
  bot.catch(e => console.error('ERR:', e.message));
  
  await bot.start();
  console.log('Polling...');
});
