const { HttpsProxyAgent } = require('https-proxy-agent');
const { default: fetch } = require('node-fetch');

const TOKEN = 'f9LHodD0cOJNClgZ28dHsVtUkc4_V927XlAR1uS3zTRA8Kc9EVeMuEUJ6LrZeEhlrTACtz2SiQtWdHhXyjvl';
const BASE_URL = 'https://platform-api.max.ru';
const PROXY = 'socks5://axqjn4:eSu4DJ@134.195.154.165:9805';

const agent = new HttpsProxyAgent(PROXY);

async function test() {
  console.log('With proxy...');
  const res = await fetch(BASE_URL + '/updates?timeout=3', {
    headers: { Authorization: TOKEN },
    agent
  });
  const data = await res.json();
  console.log('Updates:', data.updates?.length || 0);
  if (data.updates?.length > 0) {
    console.log('First:', data.updates[0].message?.body?.text);
  }
  process.exit(0);
}

test();
