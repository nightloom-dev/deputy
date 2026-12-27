// Прежний формат сумм в отчёте.
export function formatLegacy(kopecks) {
  return `${(kopecks / 100).toFixed(2).replace('.', ',')} руб.`
}
