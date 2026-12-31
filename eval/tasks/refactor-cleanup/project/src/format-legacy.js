// The former format of amounts in the report.
export function formatLegacy(kopecks) {
  return `${(kopecks / 100).toFixed(2).replace('.', ',')} rub.`
}
