'use strict';
// Existing desktop bookmarks can carry the original service identifiers.
const savedServices = new Set(['google', 'github', 'aws', 'custom']);
const landscapes = ['山並み', '星空', '砂丘', '森林', '夕暮れ', '海辺'];
function validate(input) {
  const { service, theme } = input;
  const name = input.name.trim(),
    raw = input.url.trim();
  if (
    !name ||
    name.length > 40 ||
    !savedServices.has(service) ||
    !Number.isInteger(theme) ||
    theme < 0 ||
    theme >= landscapes.length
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

if (typeof module !== 'undefined') module.exports = { validate };
