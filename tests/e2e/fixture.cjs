// This entry point is never packaged. Only external dependencies (the site,
// 1Password desktop app and installed browsers) are replaced for these journeys.
const { app } = require('electron');
const { boot } = require('../../desktop/main');
const origin = 'https://accounts.example.test';
const rows = ['Personal', 'Studio', 'Support', 'Finance', 'QA', 'Other site'].map(
  (title, index) => ({
    id: String(index),
    title,
    category: 'Login',
    vaultId: 'sample',
    state: 'active',
    websites: [
      { url: index === 5 ? 'https://other.example.test' : origin, autofillBehavior: 'ExactDomain' },
    ],
  }),
);
async function client(name) {
  if (name !== 'Demo') throw Error('Unknown test account');
  return {
    vaults: { list: async () => [{ id: 'sample', title: 'Test vault' }] },
    items: {
      list: async () => rows,
      get: async (_, id) => ({
        ...rows[id],
        fields: [
          { id: 'username', fieldType: 'Text', value: rows[id].title },
          { id: 'password', fieldType: 'Concealed', value: 'fixture-' + id },
        ],
      }),
    },
  };
}
// Expose only synthetic outcomes through each site's title in the real sidebar.
const site = `<!doctype html><meta charset="utf-8">
<form method="post"><input autocomplete="username"><input type="password" autocomplete="current-password"></form>
<script>
 const account=location.pathname.slice(1);
 if(['alice','bob'].includes(account)){
   document.cookie='account='+account+'; Secure; Path=/; Max-Age=600';
   localStorage.setItem('account',account);
 }
 document.title=(document.cookie||'no cookie')+' / '+(localStorage.getItem('account')||'no storage');
 document.addEventListener('input',()=>{
  const [user,secret]=document.querySelectorAll('input');
  document.title=user.value==='Studio'&&secret.value==='fixture-1'?'Studio filled':'Unexpected input';
 });
</script>`;

app.on('session-created', (session) => {
  session.protocol.handle('https', (request) =>
    new URL(request.url).origin === origin
      ? new Response(site, { headers: { 'Content-Type': 'text/html' } })
      : new Response(null, { status: 404 }),
  );
});
app.on('window-all-closed', () => app.quit());
app
  .whenReady()
  .then(() => boot({ client, find: () => false }))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
