import fs from 'fs';

// Usage: node extract_macys_hours.js <herald-square-page.html> <source-url>
//
// Pulls the store hours out of the Macy's Herald Square store page and prints
// them as JSON:
//
//   {
//     "source": "<url>",
//     "weekly": { "Monday": { "open": "09:00", "close": "22:00" }, ... },
//     "exceptions": { "2026-12-24": { "open": "08:00", "close": "18:00" },
//                     "2026-12-25": "closed", ... }
//   }
//
// The page carries its hours in a script line like
//   window.hours["2230817"]["primary"] = {...};
// with the weekly hours in .days and dated holiday hours in
// .children.holiday_or_exception_hours.overrides. (The page's schema.org
// "openingHours" leaves the holiday hours out, so it isn't used. The page's
// other hours block, "curbside_pickp", isn't the store's hours.)
//
// Anything unexpected is a hard error, so a changed page can't quietly fall
// back to the McDonald's API's hours.

const [file, source] = process.argv.slice(2)
const html = fs.readFileSync(file, 'utf8')

const fail = (msg) => {
  console.error(`extract_macys_hours: ${msg}`)
  console.error(`  (page: ${file}; has macys.com changed the store page?)`)
  process.exit(1)
}

if (!/151 West 34th Street/.test(html))
  fail("the page doesn't mention 151 West 34th Street")

const blocks = [...html.matchAll(/^\s*window\.hours\["\d+"\]\["primary"\] = (.*);\s*$/gm)]
if (blocks.length !== 1)
  fail(`expected one "primary" hours block, found ${blocks.length}`)

let primary
try {
  primary = JSON.parse(blocks[0][1])
} catch (e) {
  fail(`the "primary" hours block isn't JSON: ${e.message}`)
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

// One day's hours: a single open-close range, or "closed". Macy's has always
// given one range per day; more than one would need thought, so it's an error.
const range = (label, value) => {
  if (value === 'closed' || (Array.isArray(value) && value.length === 0))
    return 'closed'
  if (!Array.isArray(value) || value.length !== 1)
    fail(`${label}: expected one open-close range, got ${JSON.stringify(value)}`)
  const { open, close } = value[0]
  if (!TIME.test(open) || !TIME.test(close))
    fail(`${label}: unexpected times ${JSON.stringify(value[0])}`)
  return { open, close }
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const days = primary.days ?? fail('the "primary" block has no "days"')
const weekly = Object.fromEntries(DAYS.map((d) => [d, range(d, days[d])]))

const overrides =
  primary.children?.holiday_or_exception_hours?.overrides ?? {}
const exceptions = Object.fromEntries(
  Object.entries(overrides)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => {
      if (!/^\d{4}-\d\d-\d\d$/.test(date)) fail(`unexpected exception date ${date}`)
      return [date, range(date, value)]
    })
)

console.log(JSON.stringify({ source, weekly, exceptions }, null, 2))
