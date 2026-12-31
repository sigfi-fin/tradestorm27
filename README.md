# Trade Storm

A multi-asset trading competition platform, organised by SIGFi, the Finance Interest Group of IIM Lucknow. Around 10 to 15 teams trade seven simulated days in about two hours, with private news, disclosed Order Books, private final orders and collateralised short selling.

- [Deployment guide](docs/DEPLOY.md): put it online on free Vercel and Supabase plans
- [Admin guide](docs/ADMIN_GUIDE.md): prepare and run a competition
- [Testing guide](docs/TESTING.md): automated tests and a rehearsal checklist

> **This repository is public. Never commit real prices, news or passwords.** Enter them in the site, which keeps them in the database only. The sample data in `server/sample.js` is invented and loads only into sandbox competitions.

## Run it on a laptop

Needs Node.js 22 or newer. No database installation is required.

```
npm install
npm run build
npm start
```

Open http://localhost:3000. The first start prints the organiser username and password. Data is kept in the `data` folder.

## How it is built

| Part | Where |
| --- | --- |
| Portfolio accounting, order validation, square-off | `shared/calc.js`, used by the server and by the live preview in the browser |
| Trading-day phases | `shared/phases.js` |
| State machine, news allocation, execution, snapshots | `server/engine.js` |
| What each role may see | `server/views.js` |
| API and permissions | `server/app.js`, `server/auth.js` |
| Database schema and safeguards | `server/db.js` |
| Special rounds, market analytics, projector | `server/rounds.js`, `server/pulse.js`, `server/projector.js` |
| Exports and imports | `server/files.js` |
| Screens | `client/src` |

Money is stored as whole paise. The server decides every order window from stored end times. A day can execute only once: the database refuses a second execution. Browsers check for changes every two seconds and fetch their own view when something has changed.

## Rules this implementation settles

The brief left these open; the first three can be changed under Settings.

- Each final order stays within 50% of the initial quantity for that asset and side. Cancelling and reversing are off by default. A team can add up to 3 assets that were not in its Order Book, up to ₹1,00,000 in each, bought or shorted. All of this is set before the start.
- A team that submits no Order Book can only trade those extras that day. A team that does not confirm its final orders trades its Order Book.
- A closing price can be at most 20% above or below the previous day's, for every asset. The site refuses anything further away, whether typed or imported.
- Every open short is covered automatically at the day's closing price. Shorts never carry to the next day; long holdings do. Short collateral is checked when orders are submitted and again when they execute.
- A team in margin breach at the close is squared off automatically: largest short first, only as many units as needed, then longs if cash is still negative.
- In automatic mode the default timings add up to 16.5 minutes a day, 115 minutes for seven days, plus the time organisers take to settle and release each round.
- Collateral must come from a team's own cash. Shorting ₹1,00,000 at 120% reserves ₹1,20,000 and also holds the ₹1,00,000 of proceeds until the short is covered.
- A team cannot be long and short the same asset. It can sell its whole holding and open a short in one order.
- Quantities are whole units, so give expensive assets a small unit, such as 1/1000 of a bitcoin.
