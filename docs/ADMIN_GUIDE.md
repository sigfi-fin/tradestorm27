# Admin guide

## Prepare

1. **Create a sandbox.** Press New and choose Sandbox. On Market control, load the sample data to see a full setup.
2. **Settings.** Set capital, days, news counts, collateral, trading limits, timings and what happens on a margin breach. The page adds up the total running time.
3. **Assets and prices.** Add assets by hand, or export the Excel sheet, fill it in and import it. Day 0 is the price for Day 1 trades. No price can be more than 20% away from the day before; the site refuses it and shows the allowed range. Press Lock prices when you are done.
4. **News.** Add ten cards for each day, or import them with the template. Generate an allocation to preview it, or let the site draw one at release.
5. **Teams.** Paste the team names, one per line, and the site creates a username and password for each. To choose them yourself, write `team name, username, password` on the line, paste three columns from Excel, or use **Add one team**. Download the usernames and passwords straight away, because they are shown once.
6. **Rehearse** in the sandbox, reset it, then create the live competition and copy the setup from the sandbox. Teams are not copied, so create them again in the live one.

Market control lists anything missing and will not start until it is fixed.

## Run a day

The large blue button always performs the next step. In automatic mode the steps happen when the timer ends.

| Button | What happens |
| --- | --- |
| Start trading day | The day is announced |
| Release news | Each team sees its own cards |
| Open initial orders | Teams enter orders and submit their Order Book |
| Close initial orders | Every Order Book is frozen permanently |
| Reveal Order Book | Every team sees every team's Order Book |
| Open final editing | Teams revise privately, within the limits below, and confirm |
| Lock orders | No more changes |
| Execute orders | All valid orders trade at the previous close |
| Close market | New prices, valuations, margin checks and the day's snapshot |

- **Pause** freezes the clock for everyone. **Resume** continues from the same second.
- **+1 min** and its neighbours change the current phase only. In manual mode an order window still shuts at zero; add time to reopen it.
- A step set to 0 seconds passes straight through in automatic mode.

## Limits on changing orders

Set these under Settings before the start. They cannot change afterwards.

- Each final order must stay within 50% of the quantity frozen when the initial window closed, so 1,000 can become 500 to 1,500. Buy, sell, short and cover are judged separately for each asset. Ranges are whole units, rounded inwards: 5 can become 3 to 7, and 1 stays 1.
- Cancelling an order and reversing its direction are not allowed unless you switch them on.
- A team can add up to 3 assets that were not in its Order Book, bought or shorted, up to ₹1,00,000 in each. Selling a holding that was not in the Order Book also uses one of the 3. Set the number to 0 to allow none.
- A team that submits no Order Book can only trade those 3 extras that day.
- If a team does not confirm final orders, its Order Book executes. Settings can change this to no trades.
- Final orders must also pass the cash, holdings and collateral checks.

**Orders and ledger**, then **Order Book vs executed**, compares both for every team and day. The same table is under Exports. Teams cannot see it. A correcting trade booked by an organiser is not bound by these limits.

## Reward a team with extra news

On Market control, **Extra news for one team** is open from the news release until final orders lock. Choose the team and how many cards. The site picks them at random from that day's cards the team has not seen. Only that team sees them, marked Extra, and other teams are not told. The next day's news is dealt as usual. Each release is in the audit log.

## Watch

- **Live portfolios**: every team's cash, collateral, profit and positions, now or at any day's close.
- **Exposure**: gross, net, long and short by asset class, with money and percentage. Type 20 in the highlight box to spot teams at or above 20%. Use the last table for bonus points based on each day's close. Shorts have already been closed by then, so to see short exposure look during **Market open**.
- **Orders and ledger**: Order Books, final orders, trades, margin events and the audit log.
- **Leaderboard**: hidden from teams until you choose otherwise on Market control. Teams see a podium for the top three ranks; teams that tie stand together.

## Fix problems

Click a team's name to book a correcting trade, adjust its cash or force a square-off. Each needs a reason and is logged. A future closing price can also be corrected with a reason; a day that has closed is final.

If a team loses its password, use Reset password under Teams for a new generated one, or Edit to type one. The old one stops working at once. A team can sign in on several laptops and its draft stays in step.

## Finish

After the last close press Finish competition. Under Exports, download the Excel workbook: rankings, daily portfolios, class allocations and everything needed for bonus points. Then download a backup.
