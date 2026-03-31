import('dotenv').then(async (dotenv) => {
  dotenv.config();
  
  const TOKEN = process.env.MAX_BOT_TOKEN;
  const BASE_URL = 'https://platform-api.max.ru';
  let marker = null;
  
  console.log('=== CUSTOM MAX BOT ===');
  
  async function sendMessage(chatId, text) {
    const res = await fetch(`${BASE_URL}/messages`, {
      method: 'POST',
      headers: {
        'Authorization': TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        chat_id: chatId,
        text: text
      })
    });
    return res.json();
  }
  
  async function poll() {
    try {
      const url = `${BASE_URL}/updates?timeout=30` + (marker ? `&marker=${marker}` : '');
      const res = await fetch(url, {
        headers: { 'Authorization': TOKEN }
      });
      const data = await res.json();
      
      if (data.updates && data.updates.length > 0) {
        console.log('Got updates:', data.updates.length);
        
        for (const update of data.updates) {
          if (update.update_type === 'message_created') {
            const msg = update.message;
            const text = msg.body.text;
            const chatId = msg.recipient.chat_id;
            
            console.log('Message:', text, 'from user:', msg.sender.user_id);
            
            // Отвечаем
            await sendMessage(chatId, 'Custom bot response: ' + text);
            console.log('Sent reply');
          }
        }
        
        marker = data.marker;
      }
    } catch (e) {
      console.error('Error:', e.message);
    }
    
    poll();
  }
  
  console.log('Starting polling...');
  poll();
});
