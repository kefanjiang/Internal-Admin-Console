const formatters = new Map();

function formatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Convert a UTC instant to the tenant-local calendar date and minute-precision time. */
function toLocal(isoUtc, timeZone) {
  const parts = {};
  for (const p of formatter(timeZone).formatToParts(new Date(isoUtc))) parts[p.type] = p.value;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, dateTime: `${date} ${parts.hour}:${parts.minute}` };
}

module.exports = { toLocal };
