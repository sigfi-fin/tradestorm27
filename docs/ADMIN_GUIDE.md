# Admin guide

## Prepare

1. **Create a sandbox.** Press New and choose Sandbox. On Market control, load the sample data to see a full setup.
2. **Settings.** Set capital, days, news counts, collateral, trading limits, timings and what happens on a margin breach. The page adds up the total running time.
3. **Assets and prices.** Add assets by hand, or export the Excel sheet, fill it in and import it. Day 0 is the price for Day 1 trades. No price can be more than 20% away from the day before; the site refuses it and shows the allowed range. Press Lock prices when you are done.
4. **News.** Add ten cards for each day, or import them with the template. Generate an allocation to preview it, or let the site draw one at release.
5. **Teams.** Press **Upload team sheet** and choose an Excel file with the columns Team Name, Userid and Password; email addresses work as user IDs. Or paste the team names, one per line, and the site creates a username and password for each. To choose them yourself, write `team name, username, password` on the line, paste three columns from Excel, or use **Add one team**. Download the usernames and passwords straight away, because they are shown once.
6. **Rehearse** in the sandbox, reset it, then create the live competition and copy the setup from the sandbox. Teams are not copied, so create them again in the live one.

Market control lists anything missing and will not start until it is fixed.

## Run a day

The large blue button always performs the next step. In automatic mode the steps happen when the timer ends, except settling a round and releasing its results, which wait for you.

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
- **Back**, under the tabs on every organiser screen, takes back the last step and names it first. Press it again for the step before. Going back to an earlier phase pauses the clock with at least a minute left: press **Resume** when ready. Orders already submitted in the reopened window are kept. Teams never see the button, but they may have read news, Order Books or results that you take back. The last 40 steps are kept. Pause, time changes, projector actions and commentary have their own controls, and resetting a sandbox or creating a competition or organiser cannot be taken back.
- **+1 min** and its neighbours change the current phase only. In manual mode the timer is only a guide: an order window stays open after zero, until you press the button that closes it.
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

## Reward teams with extra news

On Market control, **Give extra news** is open from the news release until final orders lock. One window lists every team; set how many cards each gets and send them together. The site picks them at random from that day's cards the team has not seen. Only those teams see them, marked Extra, and other teams are not told. The next day's news is dealt as usual. Each release is in the audit log.

## Settle and release a round

A round is a trading day. The clock waits for you twice:

1. When trades have executed, press **Preview settlement**. Check the closing prices and every team's result, then **Confirm settlement**. If a price changed since the preview, the site asks you to look again. A round settles once.
2. Teams still see their old portfolios. Present the results on the projector if you like, then press **Release results to teams**. The next day can start after that.

Before the start, Settings can switch both to automatic. Closing prices for the current round can be typed under **Rounds** until you confirm the settlement, and never more than 20% from the previous close.

## Special rounds

**Rounds** lists all seven with their themes, special mechanics and status. Change any round before it begins.

| Round | What is special |
| --- | --- |
| 1, 2 | Normal trading |
| 3 Market Crash | You type the closing prices. Teams get no warning |
| 4 Free Hit | Each team protects one position. A loss on it is paid back in full; a profit is kept |
| 5 Double Down | Each team picks up to two positions. Their profit or loss counts twice |
| 6 Extra Capital | You choose an amount for each team in one window before the round. The team trades with it separately in final editing |
| 7 Final Showdown | Your secret switch removes the limits on changing orders |

- Teams choose Free Hit and Double Down positions during final editing, from anything they will hold. The choice locks at the first confirmation. A team that does not confirm has no choice recorded. Other teams never see choices or Extra Capital trades.
- A Double Down loss can take cash below zero. Nothing is sold. In the next round the team can only sell until its cash is covered.
- Extra Capital positions close at the end of the round and the team keeps any profit. A loss counts on the leaderboard at once and is taken from cash after the last round.
- The round 7 switch works from the moment initial orders close until final orders lock. Teams learn of it only when you turn it on. Cash and collateral rules stay.

## Market Pulse and the projector

**Market Pulse** shows each settled round's movers, winners, losers, short sellers, leaderboard and the effect of its special rule. Only organisers can open it.

Choose a round with the buttons at the top. Everything below belongs to that round alone, in four parts: the market heat map, the three best and worst single positions, the three teams with the largest profit and loss, and highlights of the round's own rule. In Double Down the highlights count only what the doubling added. **More cards for the projector** holds the leaderboard and the other cards.

**Sound effects** come from the projector screen, once for each thing you reveal and once when a new round begins. Click once on that screen after opening it: browsers keep a page silent until then. You can mute, set the volume, disable the sounds or play one by hand. Refreshing never repeats a sound.

1. Press **Open projector screen** and drag that window to the projector. Press F11 for full screen. The link needs no sign-in, so do not share it.
2. Choose the round and press **Use round**.
3. Reveal cards one at a time, or place by place. The small preview shows exactly what the audience sees. Nothing else is ever sent to the projector.
4. **Freeze the screen** lets you prepare changes and show them together. **Waiting screen**, announcements (including **Round 1**, **2** and **3**, which say only that the round is starting), the price ticker and animations have their own buttons.
5. Commentary is written from the round's results. Edit, delete or add lines, tick the ones you want and reveal them.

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

## Attacks between rounds

After you release a round's results, its best three teams each choose one team on their own screens. The team they choose gets one news card in the next round instead of its usual hand, however many teams attack it. The best three are the three best results of that round, even if they are losses; equal results share a place, so a tie for third lets more than three teams attack. They may attack each other, and each team chooses once.

- Choosing is open from the release until the next round's news goes out. **Market control** shows who has chosen; you can choose, change or clear a choice there.
- The target is told when the news goes out. **Market Pulse** has **Who Attacks Whom**, **Teams Under Attack** and an **ATTACK** announcement for the projector. If a team chooses after you revealed a card, press **Update the screen**.
- There are no attacks after the last round. Taking back a settlement with **Back** clears the choices made after it.

