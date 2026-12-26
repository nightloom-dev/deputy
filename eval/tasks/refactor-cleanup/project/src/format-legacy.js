// Формат сумм для бухгалтерии: без знака валюты, с запятой.
export function formatLegacy(kopecks) {
  return (kopecks / 100).toFixed(2).replace('.', ',')
}
