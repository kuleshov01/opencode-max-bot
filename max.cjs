const { default: fetch } = require('node-fetch');

const TOKEN = 'f9LHodD0cOJNClgZ28dHsVtUkc4_V927XlAR1uS3zTRA8Kc9EVeMuEUJ6LrZeEhlrTACtz2SiQtWdHhXyjvl';
const BASE_URL = 'https://platform-api.max.ru';

async function poll() {
  console.log('Polling...');
  const res = await fetch(BASE_URL + '/updates?timeout=30', {
    headers: { Authorization: TOKEN }
  });
  const data = await res.json();
  
  if (data.updates?.length > 0) {
    console.log('Got:', data.updates[0].message?.body?.text);
    
    // Отправить ответ
    const chatId = data.updates[0].message.recipient.chat_id;
    const text = data.updates[0].message.body.text;
    
    await fetch(BASE_URL + '/messages', {
      method: 'POST',
      headers: { 
        Authorization: TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        chat_id: chatId,
        text: 'OK: ' + text
      })
    });
    console.log('Sent reply!');
  }
  
  poll();
}

poll();
