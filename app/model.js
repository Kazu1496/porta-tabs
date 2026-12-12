'use strict';
const services = {
  google: { name: 'Google', url: 'https://accounts.google.com/' },
  github: { name: 'GitHub', url: 'https://github.com/' },
  aws: { name: 'AWS', url: 'https://console.aws.amazon.com/' },
  custom: { name: 'その他', url: '' },
};
const colors = ['blue', 'purple', 'orange', 'green', 'pink', 'turquoise'];
const landscapes = ['山並み', '星空', '砂丘', '森林', '夕暮れ', '海辺'];
const starter = [
  ['google', '仕事用', 0],
  ['github', '開発用', 1],
  ['aws', '本番環境', 2],
  ['github', '個人開発', 3],
  ['google', 'プライベート', 4],
  ['aws', '検証環境', 5],
].map(([service, name, theme], i) => ({
  id: 'start' + i,
  service,
  name,
  theme,
  url: services[service].url,
  favorite: false,
}));
function validate(input) {
  const { service, theme } = input;
  const name = input.name.trim(),
    raw = input.url.trim();
  if (
    !name ||
    name.length > 40 ||
    !Object.hasOwn(services, service) ||
    !Number.isInteger(theme) ||
    !colors[theme]
  )
    throw Error('名前、サービス、テーマを確認してください。');
  let url;
  try {
    url = new URL(raw);
  } catch {}
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !/^https:\/\//i.test(raw)
  )
    throw Error('ユーザー名・パスワードを含まない https:// の URL を指定してください。');
  return { name, service, theme, url: url.href };
}

if (typeof module !== 'undefined') module.exports = { starter, services, validate };
