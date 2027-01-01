# Testing guide

## Automated tests

```
npm install
npm test
```

This uses an embedded Postgres and takes about 30 seconds. To run the same tests on a real server, set `TEST_DATABASE_URL` to a Postgres address where databases can be created. GitHub runs them on every push.

| Requirement | Test file |
| --- | --- |
| Simultaneous logins, role permissions, private news, hidden prices | `platform.test.js` |
| Random news distribution | `platform.test.js` |
| Submission, disclosure, final revisions, locking, simultaneous execution, duplicate prevention | `platform.test.js` |
| Limits between initial and final orders, attempts to get around them, organiser record | `deviation.test.js` |
| Several teams in one asset, continuous holdings, selling | `platform.test.js` |
| Opening, covering and valuing shorts, insufficient and combined collateral | `calc.test.js` |
| Editing confirmed final orders, asset classes, team sheet, Market Pulse figures, sounds | `rounds.test.js` |
| Margin breaches, automatic and manual | `calc.test.js`, `platform.test.js` |
| Exposure calculations and admin exposure figures | `calc.test.js`, `lifecycle.test.js` |
| Leaderboard privacy, audited corrections, sandbox separation, imports | `platform.test.js` |
| Free Hit, Double Down, Extra Capital, secret rule, settlement, release, projector privacy | `rounds.test.js` |
| Pause and resume, refresh, reconnection, outage, restart, backup and restore | `clock-and-recovery.test.js` |
| Complete seven days with 15 teams, rebuilt independently from the trade ledger | `lifecycle.test.js` |

## Rehearsal checklist

Do this in a sandbox on the real address.

1. Load the sample data and add as many teams as you expect.
2. Sign in on several laptops, two of them as the same team. Check that the timers match and the shared draft stays in step.
3. Submit an Order Book, refresh the page and check that the draft and timer are unchanged.
4. Turn one laptop's Wi-Fi off and on during an order window. It should show Reconnecting, then catch up.
5. Reveal the Order Books, change an order in final editing, and check that other teams still see the original.
6. Try to short more than the cash allows. The site should state the extra cash needed.
7. Pause and resume. Every timer should freeze and continue together.
8. Preview and confirm the settlement, reveal a card on the projector, release the results, and compare one team's value with your own spreadsheet.
9. Download the Excel workbook and a backup.
10. Close initial orders before one team has submitted, press **Back**, then **Resume**, and let that team submit.
11. Reset the sandbox.
