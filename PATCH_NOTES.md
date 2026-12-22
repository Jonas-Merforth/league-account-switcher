# Patch Notes

Short, easy-readable notes for each release, with a quick overview followed by detailed patch notes. New unreleased changes go at the top.

## Unreleased

**Overview:** Speeds up account switching until League launches, introduces the new Live Stats tab (with a Compact view for your second screen, armor and magic resist advice for tanks, objective timers, personal damage breakdowns, a live fight timer that follows Death Recap, damage taken, live Team damage, Takedowns, Healing & shields with anti-heal and Serpent's Fang insights, penetration and damage item comparisons, live lane-by-lane Gold tracking, a Team ranking card with damage per kill, an item advice strip, collapsible cards, Always-on tracking, and saved match history), the new Item Optimizer page for your second screen (what to buy next and why, a plan for the next items, enemy forecast, what-if sandbox, teammate advice, and a review of the items in past games), friend match score previews updated for League patch 26.24, Auto Lock-In, parallel friend fetching, automatic League hotfix support, and a rewritten Help guide.

**Detailed Patch Notes:**
- The Item Optimizer now tells you what to buy: the best damage item and the best item to stay alive side by side, with the one that fits your class marked “Buy this”. Damage dealers are only sent to defense when they keep dying the same way. Each pick says why, and healers get a pick for their team instead of damage.
- It turns the pick into what your gold buys right now, like “Buy now: Zeal + Scout’s Slingshot, then 850 g to go”, plans your next three items in the best order, and suggests a swap once your build is full and the gain is clear.
- When Live Stats names another item, the page says so and explains the difference.
- The Item Optimizer knows every champion’s abilities: how much each one gains from Ability Power, Attack Damage or Health comes from the game’s own files and is updated with every patch. An item counts for the abilities you really hit with, so a tank whose damage grows with Health sees that too. Checked against about 600 real purchases, its numbers now come much closer to what the items really added.
- The Item Optimizer shows every enemy with their items, Armor, Magic Resist and Health, and what they will probably buy next. When that makes another item better for you, it gets a “Better soon” hint. The ranking itself always uses what is true right now.
- The Item Optimizer lights up when the item to buy changes and says what it was before. If you want, it also plays a short sound, but not right after your own purchase.
- Every teammate gets a suggestion too, so you can tell them what would help most. It is rougher than your own advice, because who they fight is estimated.
- “What if” in the Item Optimizer: put any six items together and see at once what they change, in your running game or in a saved one. It also tells you when League doesn’t allow two items together.
- Past games in the Item Optimizer: pick a saved game and see every item you bought, judged by what the fights said when you decided for it and by what came after. You also get the build that would have fit the game best next to yours, who you were up against, and whether you won. Games from now on are saved with all the details; older ones get a rough version.
- Trend lines show how the damage you take, the enemies’ Armor and Magic Resist, and your own damage shift over the game, so you see why the advice changes.
- The Item Optimizer now values every item against your running game. With tracking on in Live Stats, each item shows how much more damage you would have dealt to champions with it, and how much more of the enemies’ damage you would survive, both in total and per 1,000 gold. It uses your real hits against each enemy’s current Armor, Magic Resist and Health, and their hits against yours, and focuses on recent fights: the last five minutes for your damage, the last ten for who hits you. The table sorts by damage per gold by itself; click Survivability to see the best defensive buys.
- Counter items join the comparison even when your champion rarely builds them: anti-heal, anti-shield, penetration, stasis, spell shield, anti-crit, and anti-magic items, each with a label saying what it answers. Only the ones that fit your class show up, so a marksman never gets told to buy a tank item.
- Nearly every item effect is now counted, like Runaan’s bolts, Heartsteel, burns, Spellblade hits, Lifesteal and Stasis. How much they really do was measured in about 200 recorded games.
- The Item Optimizer knows about parts you already own (an item costs less and only counts what it adds), greys out items you can’t combine with one you have (for example two Last Whisper items), and marks items whose special effect is only partly counted with ≈. Hover a number to see how much comes from stats, penetration, and effects.
- In Summoner’s Rift games, the Item Optimizer also shows each item’s win rate against your lane opponent when enough games exist.
- New Item Optimizer page: open it from the ⋯ menu or with the shield button next to the tabs and it shows up in your browser, ready for a second screen. It lists the items players actually build on your champion, with win rate, pick rate, cost, and when they are usually bought, plus the common build order, boots, and starting items. It follows your live game automatically (champion, role, and ARAM), marks the items you already own, and you can also look up any champion yourself. Numbers come from Lolalytics, with U.GG as a backup.
- New **Compact** view in Live Stats, made for a second screen: what to buy next, four numbers for your class and one row per enemy on the first screen, the rest below it when you scroll. It is the view Live Stats opens with, and your choice is remembered. The bigger the window, the more you see at once: a tall or fullscreen window adds your team, the last fight, gold, your place on the team, who deals the enemy’s damage and who heals. Detailed is still there with every card.
- New **Defense** card for tanks and bruisers. It shows whether Armor, Magic Resist or Health keeps you alive longest right now, the best items for it, and how much of the damage thrown at you is blocked. It also tells you why, like “Most damage is physical, but your 131 Armor already blocks 57% of it.”
- Detailed now uses your whole window, with up to four columns, and wide cards show more in each row, like K/D/A, damage taken and unspent gold. Drag cards between columns, and every window size remembers its own order. The app also opens where you left it, so it comes back on your second screen.
- Item advice now goes by damage for the price, always gives one clear answer and doesn’t jump around while you read it. It also knows Liandry’s, Shadowflame, Terminus, Lethality items and Sorcerer’s Shoes, and tells you which item to sell once your build is full.
- Anti-heal advice names the item that fits your build, what it costs and how much healing it would have stopped. It tells you when a teammate should buy it instead, and champions who regenerate a lot, like Dr. Mundo, now count too.
- New line with the next objectives on Summoner’s Rift: dragon (and whose soul is next), Voidgrubs, Rift Herald and Baron. Inhibitors show while they are down, also in ARAM Mayhem.
- Live Stats now shows champion portraits and item icons.
- Latest fight also shows who hit you, and a poke you didn’t answer no longer wipes your last fight.
- Damage dealt shows how much of your damage each enemy takes to kill, and Healing can list what healed you: abilities, items, lifesteal and teammates.
- Takedowns now counts everything the killer dealt in the last 20 seconds instead of only the final hit, so players who finish kills no longer rank too low. It also leads with your place.
- Your own gold is now exact, other players’ gold is closer, and the richest enemy is named.
- Fixed several wrong numbers: basic attacks fired through abilities (Jhin, Draven, Varus and others) count as basic attacks, almost no damage is left unnamed, shields that simply run out no longer count as blocked damage, and Tanked / death no longer ranks people wrong between updates.
- Fixed players with hidden names showing up with hundreds of thousands of gold, and Neeko, Viego and Gnar changing their name mid-game.
- The live fight timer now matches League’s Death Recap to within a second in about 4 out of 5 ARAM deaths, up from 2 in 5. We found out why it was off: Death Recap also starts counting when you or an enemy uses an ultimate or summoner spell shortly before the first hit.
- Penetration now compares the damage you’d gain from finishing a pen item with Infinity Edge, Bloodthirster or Rabadon’s. Hover to see the gold left to spend and how much AD or AP would match it.
- Item advice is smarter about your build: it tells you to finish an item you’ve already half paid for, turns Executioner’s Calling into Mortal Reminder, knows Wooglet’s Witchcap, says when all six slots are full, and no longer suggests damage items to tanks or % Pen as a first item.
- The damage breakdown under All targets now shows for nearly every finished game, including ones you already played. It used to disappear whenever League’s total differed slightly.
- Finished games word their advice as a look back instead of telling you what to buy.
- Fixed finished ARAM games comparing gold between made-up lane opponents. Lane lead is now hidden in modes without lanes.
- Account switching is now several seconds faster from clicking Switch to League launching, whether nothing is open, only the Riot Client is open, or League is already running.
- New Team ranking card at the bottom of Live Stats: see how you compare with your teammates on damage per gold, damage per kill, damage dealt per damage taken, kill participation, KDA, lane lead, damage tanked per death, and healing + shielding for teammates. Every tab shows your current place, so one glance tells you where you stand. Tied players share a place, and Lane lead only appears in modes with lanes.
- Open item advice (anti-heal, Serpent’s Fang, penetration) now also shows in one strip at the top of Live Stats. Click a line to jump to its card (Serpent’s Fang opens the Shields view).
- The Healing card now shows the healing each champion receives, split into self-healing and healing from teammates. An enchanter no longer looks like the anti-heal target; the carry they keep alive does.
- Once your team owns anti-heal, the Healing card shows how much of the flagged healers’ fight healing it actually covered and how much was healed without it, and warns you when it is rarely applied. A teammate’s Thornmail is shown as “at most”, since the app can’t tell which hits on them were basic attacks.
- Damage taken now splits damage types for enemy champions only (minions, turrets, and monsters no longer skew Armor vs Magic Resist), and shows at the bottom how much of their damage comes from basic attacks vs abilities.
- The Penetration headline now shows the gain on all of your damage, not only on the damage type the item boosts.
- Fixed the Mortal Reminder suggestion quoting Lord Dominik’s Armor Pen and Giant Slayer, and Lord Dominik’s being suggested over Mortal Reminder for champions who don’t build crit.
- Serpent’s Fang advice for a melee teammate now quotes the 50% shield cut they would get, not yours.
- Fixed Black Cleaver hiding the % Armor Pen recommendation. It lowers Armor instead of adding Armor Pen, so Last Whisper items are still suggested against tanks.
- Updated Live Stats and friend score previews for League patch 26.24.
- Live Stats cards can now be collapsed down to their top summary (headline totals, type bars, team gold bar, and anti-heal / Serpent’s Fang / penetration advice banners), with Collapse all and Expand all buttons at the top and remembered per-card state.
- Added live Shields tracking and Serpent’s Fang advice to the Healing card (now Healing & shields): switch between Healing and Shields to see how much damage each champion’s shields blocked, with mode-aware and role-aware thresholds (Summoner’s Rift vs ARAM / ARAM Mayhem, melee vs ranged/crit) so melee AD allies get flagged before ranged carries. Anti-heal now focuses on in-combat healing (ignoring jungle-camp and out-of-combat sustain) and also catches backline enchanters.
- New Penetration card in Live Stats: tracks every enemy’s live Armor, Magic Resist, and bonus Health (for Giant Slayer), adapts to your own main damage type and crit/Infinity Edge build, keeps guiding you to finish Last Whisper / Blighting Jewel components, and respects heavy armor-stacking tanks even before you’ve hit them much. Once you buy % Pen, the card flips to show how much bonus damage your current penetration is giving you (splitting % Pen vs Lethality / Flat Magic Pen per enemy, or combining both schools on hybrid items like Terminus), and weighs LDR’s Giant Slayer against Mortal Reminder’s Grievous Wounds when anti-heal is also needed.
- Fixed Live Stats showing generic labels like “Q ability” or raw internal names for abilities whose spells differ from their live ability ID (such as Ryze Q, Azir Q/E, Yasuo Q, Akali E2/R2, Miss Fortune Q bounce, Twisted Fate cards, and many champion passives).
- Shortened the Fix failed sessions prompt and listed the affected accounts directly in it.
- Improved live estimate accuracy across Team damage, Gold, and Healing: simultaneous hits now weight attackers by their typical damage instead of splitting 50/50, live Gold fixes late-game Summoner's Rift kill gold, death-streak assist recovery, Twisted Fate's bonus minion gold, and consumed/sold starter gold, and your own Healing card uses exact captured damage taken.
- New Gold card in Live Stats: shows total team gold with a two-color comparison bar on top and live gold for every player below (including unspent gold), lined up lane vs lane (Top vs Top, Jungle vs Jungle, etc.). Switch to Only you to keep the team gold bar on top and show only you vs your lane opponent. Estimates update retroactively from the spectator feed and switch to Match History totals after the match.
- Fixed Team damage falling back to enemy-only damage taken in matches with champions like Seraphine or Aatrox when the spectator feed hasn't arrived yet.
- League hotfixes on a supported patch now keep working automatically in the Damage tab and friend scores, and stop with an unsupported notice if a hotfix ever changes game packet layouts.
- The active account shows that you're signed in. When Friends renews a saved session, Accounts remembers the check after you leave Friends or restart the app.
- Latest fight now uses more signs of champion combat to time your fights. Team damage also gives killers less estimated damage when assist numbers come in.
- The Help guide was rewritten to be shorter and easier to follow, and now covers Friends, Chat, Queue Relay and the Damage tab.
- Hover over Full match, Takedowns, or the Team damage badges to see what the numbers include and where they come from.
- Damage tracking defaults to Always on and stays ready for the next match after your PC wakes from sleep.
- New Healing card in Live Stats: see how much every champion heals, on themselves and on teammates, and how much of the damage they take they heal back. When an enemy out-heals your damage and nobody on your team has anti-heal yet, the card suggests buying it.
- Fixed damage tracking failing when started right after restarting the app. It now waits a few seconds for the previous recorder to close.
- Friends now fetches selected accounts in parallel by default. You can turn off Aggressive friend fetching in Settings.
- Auto Lock-In locks your hovered champion in the final second of your pick turn by default. Choose Instant in Settings to lock as soon as you hover on your turn, or turn Auto Lock-In off in the toolbar.
- Always on keeps tracking through temporary units, busy game logs and recording limits. Reconnects appear under one game, with each recording available to reopen.
- Latest fight now shows a zero-damage recap without saying the fight never happened.
- Fixed the Damage meter going blank when League reports actions from temporary units during a match.
- Fixed Always on damage tracking sometimes stopping when League was still closing the previous match.
- Installed builds save compact damage history. The raw packet capture is temporary while tracking.
- Damage tracking now has an Always on mode that records each new match until you stop tracking or quit the app.
- Pick a saved game in Live Stats to reopen its damage, fights and team totals.
- Fixed champion names disappearing from the final Team damage scoreboard.
- Team damage now leads with your place, like “2nd of 5 on your team”, colored gold, silver or bronze for the top three. Your row is highlighted with your place, and the card also shows your place in the whole game.
- Tracked game and Latest fight show your top 5 damage sources. Click “Show more” to see the rest.
- Fixed the Damage tab and friend scores saying the patch is unsupported after League's 26.23 hotfixes.
- The new Live client features switch is on by default and controls friend score previews and the Live Stats tab.
- The live part of Team damage is more accurate. It now accounts for healing, and whenever a champion dies it corrects the fight using League’s own kill and assist numbers.
- Fixed two cases where the live part of Team damage could be off: your finishing blow could wipe out a teammate’s damage on that kill, and damage could be counted twice for a moment when the confirmed totals updated.
- Team damage now keeps up with the game. On top of the confirmed totals, each player's bar gets a live part for the damage since then, estimated from the hits your game sees, so the card no longer runs half a minute or more behind. Estimated numbers are marked with “≈” and are replaced by the confirmed ones as they arrive. Your own damage stays exact.
- Team damage also shows a live estimate at the very start of a game and in games League publishes no replay feed for.
- The Auto refresh controls now line up with the Friends filters when the toolbar wraps.
- The Damage tracker and friend scoreboards now work together on League patch 26.23. Hover over a friend in Ranked Solo, Flex, Normal Draft, or ARAM Mayhem to see their delayed score while tracking your own game.
- Start tracking mid-game and your damage total catches up when the replay feed reaches you. Earlier damage appears in a gray “Before recording” row below your abilities.
- Team damage has a live Takedowns view. When a champion dies, it shows the damage credited to each assister and the killer’s final hit. Full match still shows everyone’s confirmed totals.
- New Team damage card: see how your damage compares with every teammate and enemy while you play, with your share of your team’s damage and your rank. It updates every 30 seconds, about half a minute to a minute behind the live game in ARAM, and switches to the final Match History numbers after the match.
- A new Damage dealt card shows how your damage split across the enemy champions, with a damage type bar for each, so you can see who you focused. Under All targets it also shows minions, turrets and monsters.
- Damage taken now counts every source, including minions and turrets, so it matches League’s own Damage Taken number. The Champions/All targets switch only changes your own damage.
- Fewer damage sources show as Other: ARAM Mayhem effects such as the Guest of Honor Bees, Runaan’s Hurricane bolts, and effects that go off when an enemy hits you now have their own rows.
- Starting the Damage tracker after the game has begun works without reconnecting. Champion damage, damage taken and the enemy list fill in from that moment, and the tab shows when tracking began.
- You can drag the Damage cards into any order. The order is remembered.
- The Damage tab counts damage the same way League does, so its totals match the end-of-game stats.
- Fully tracked games no longer show “partial coverage”.
- The Damage tab now shows damage taken: the total with its physical, magic and true split, and a bar for each enemy champion showing how much they dealt to you and with which damage type.
- The Damage tab stops refreshing while the app is minimized or hidden, so it does less work while you play.
- Fixed Firebrand and Infernal Conduit showing up as Slow Cooker. Shared Mayhem damage appears as Burn until Match History can confirm which augment you had.
- The latest fight uses League’s outgoing Death Recap damage totals.
- The Damage tab has a cleaner layout made for the narrow window: one Start/Stop button, a recording status line, a damage type bar, and a ranked list of what dealt your damage.
- Damage sources now show real names instead of “Unknown source”: your abilities (including pets like Zyra’s plants), basic attacks, items such as Liandry’s Torment, ARAM Mayhem augments, runes, and summoner spells.
- The Damage tab can show League’s exact fight time when the Death Recap arrives just before or after the rest of the death update.
- The live fight timer counts both hitting and being hit by champions. It keeps running between hits, so the duration is closer to League’s Death Recap.
- The latest fight card uses League’s Death Recap fight time when you die. It estimates the duration again when you start a new champion fight.
- Live Stats shows observed damage for the tracked game and the latest fight. It includes damage types, known abilities, and a configurable pause between fights.
- Live Stats defaults to Champions and lets you switch to All targets.
- The Champions view shows when damage is still being decoded or the targets are unknown.
- Live Stats labels reported damage and shows how many seconds each DPS value covers.
- The full-game card uses League’s Match History totals once they’re available. Jungle and minion hits no longer extend the latest champion fight.

## v1.0.25 - 2026-10-16

**Overview:** Updates logins and friend sessions for Riot's newer client, expands silent background notification cleanup, simplifies Queue Relay to a single switch, and improves multi-account chat, settings sync, and Start with Windows reliability.

**Detailed Patch Notes:**
- Notification cleanup now closes lingering challenge and reward celebration popups without changing tabs or moving the mouse.
- Accounts with a recently verified Friends session no longer show an age-based expired-session warning.
- Fixed automatic sign-in getting stuck on an empty Riot login screen after signing out of League.
- Collection's cached notification dot now refreshes automatically without opening tabs or restarting League.
- Login and session repair now close Riot's newer client completely and request its login controls directly, with clearer diagnostics if the form is unavailable.
- Repeated Enter presses no longer send a chat twice, and pending login verification is no longer shown as a completed sign-in.
- Fixed a false settings-sync warning after League reformats its saved settings file.
- Notification cleanup also acknowledges available challenge and champion mastery level-up notices in the background.
- Chat now keeps old messages in order, removes room-event spam, avoids duplicate sends/history, and reconnects safely across account switches. Closing a chat keeps its saved history.
- Background login now fills Riot's form directly, checks Stay signed in, and verifies the account before saving its refreshed session.
- Shared settings now keep voice hotkeys from overriding gameplay bindings when switching accounts.
- Fixed an error dialog during startup checks when the launching terminal closes early.
- Settings sync now saves your latest changes before switching accounts, verifies them after login, and reliably makes settings writable again.
- Notification cleanup now handles Hall of Legends and newly listed event passes, Classic mission badges, and loot/reward notices directly in the background.
- Fixed Start with Windows opening Electron's welcome screen, including reliable startup from development checkouts and folders with spaces.
- Queue Relay now has one always-visible on/off switch, so any lobby member using Account Switcher can start the leader's queue without approving every Riot account separately.
- Fixed automatic logins and friend-session repairs sometimes missing all typing or leaving "Stay signed in" unchecked when Riot uses a different login layout.
- Fixed Friends sessions and account switching for Riot's new saved-login format, including safely retaining rotated sessions after each Friends refresh.
- Fixed Friends repair and client status incorrectly treating old League or Riot Client lockfiles as running clients.

## v1.0.22 - 2026-07-22

**Overview:** Adds custom local sound support for queue-accepted and champion-select dodge notifications.

**Detailed Patch Notes:**
- Queue-accepted and champion-select dodge notifications can now use your own local sound files, with previews and one-click resets to the built-in sounds.

## v1.0.21 - 2026-07-22

**Overview:** Adds champion-select dodge sound alerts, speeds up background password logins, and makes client cleanup avoid clicking around League.

**Detailed Patch Notes:**
- Made password fallback sign-ins start and finish much faster while keeping background typing resilient when you switch windows.
- Sound notifications can now also alert you when someone dodges in champion select, using a different sound from the queue-accepted chime.
- Login typing now keeps going when you switch to another window, and retries enable "Stay signed in" before entering credentials.
- Automatic cleanup and “Clean up now” no longer click around League; an explicit idle-only deep clean is available for stubborn visible dots without moving the real mouse.
- Added an experimental next-session fix for the stubborn TFT dot when Riot omits its offer data.

## v1.0.20 - 2026-07-14

**Overview:** Adds multi-account League chat with live friend status, groups friends playing in the same match, adds batch session repair, and fixes Queue Relay and auto-accept edge cases.

**Detailed Patch Notes:**
- Manual ready-check declines now cancel a pending delayed auto-accept instead of being overridden.
- Fixed Queue Relay permissions becoming unclickable after spending time in a game or post-game screen.
- Friends in the same match now stay together in the list without overriding favorites.
- Friends who are in the same match now show up as playing together in the Friends list.
- Fixed Queue Relay repeatedly printing background errors after connecting.
- Fixed Away and in-game friends sometimes flipping to plain Online between Friends refreshes when they also had another chat connection open.
- Friend refreshes now update in a stable status bar without making the friend list jump or interrupting cards while you hover them.
- Friend refresh failures now explain whether they need a retry or a fresh login, and broken saved sessions can be repaired together in Riot Client without repeatedly launching League before returning to the account you were using.
- Added multi-account chat: pick any account that shares a friend, keep each source → friend conversation separate, see live presence and unread counts, and keep recent history encrypted locally.
- Added a configurable chat online timeout, with three minutes as the default, so background chat accounts disconnect automatically when idle.
- Fixed new replies staying hidden when they arrived shortly after closing a chat.
- Kept friend cards tidy when Chat and lobby actions appear together, without clipped source-account pills or redundant unavailable buttons.
- Fixed sent chat text remaining in the message field after pressing Enter or Send.
- Made leased background chat accounts appear online to League friends until their chat timeout expires.
- Added full live friend status to chats, with familiar presence colors and hover details for games, queues, champions, and lobbies.
- Synced a friend's status across chats from different accounts and made narrow chat rows lead with the friend's name instead of a clipped route.
- Made chat use the same resolved friend status as the Friends list, avoiding generic online signals overriding Away or in-game states.

## v1.0.19 - 2026-07-12

**Overview:** Adds an optional auto-accept queue chime, lobby player-count badges, quick account switching from friend source badges, and improved queue stats.

**Detailed Patch Notes:**
- Friend lobbies now show their current occupancy, such as 2/5 for Flex or 1/2 for Solo/Duo, in a compact badge that stays readable in narrow mode.
- Replaced the unclear Stats menu symbol with a proper chart icon.
- Added an optional volume-controlled chime when the app auto-accepts a queue, so muted League clients no longer make queue pops easy to miss.
- Fixed game stats for every queue, including ARAM Mayhem, and made the most-played accounts appear first with each game-type breakdown available on hover.
- Friend source badges can now switch straight to that account, prefer the accounts you use most, and include a small stats view for logins and games by queue.

## v1.0.18 - 2026-07-12

**Overview:** Expands client cleanup to clear all League-home cards and League/TFT mission notices silently.

**Detailed Patch Notes:**
- Client cleanup now clears every League-home card plus new League and TFT mission notices without opening the objectives window.

## v1.0.17 - 2026-07-12

**Overview:** Fixes recurring Collection and TFT dot cleanup along with several Friends list and open-lobby join issues.

**Detailed Patch Notes:**
- Kept crowded friend cards tidy by compacting the party-friend badge while preserving its details on hover.
- Away friends with an open lobby can now still be joined, matching the League client.
- Fixed misleading zero-loss records and rank-tooltip flickering in the Friends list.
- Fixed open-lobby rejoining after an account switch when League's lobby service takes a few extra seconds to become ready.
- Fixed recurring Collection dots by tracking each collectible category's real unlock state, including Chromas, and quietly clearing an already-visible parent dot once.
- TFT cleanup now also clears Store and seasonal-event tab dots, discovering rotating event tabs automatically and handling Riot's zero-progress edge case.

## v1.0.16 - 2026-07-11

**Overview:** Keeps Queue Relay and the active account's Friends list working via live League credentials even if the saved session needs repair.

**Detailed Patch Notes:**
- Queue Relay and the current account's Friends list now use the signed-in League client's live credentials, so they keep working even when that account's saved friend session needs repair. Refreshed sessions are also checked automatically after normal captures and switches.

## v1.0.15 - 2026-07-11

**Overview:** Introduces opt-in Queue Relay, quiet background reward and notification dot cleanup, automatic open-lobby carryover when switching accounts, a live current-account panel in Friends, and background login typing.

**Detailed Patch Notes:**
- Added an opt-in Queue Relay that lets a permitted lobby member ask the leader's Account Switcher to start matchmaking without sending a League chat message.
- Made Friends actions follow the current account's lobby and game state live, explain disabled actions on hover, disable joins that League would reject, and hide the active account from its own friend list.
- Stopped stale last-match details from showing idle friends as being on a post-match screen.
- Made aggressive Friends refreshes much lighter by safely reusing short-lived Riot credentials and decrypting selected saved sessions together.
- Kept the full detailed diagnostic log while batching busy bursts into fewer disk writes.
- Changing the Friends auto-refresh interval now refreshes immediately when the new interval is already due.
- Fixed the app name shown for League Account Switcher in Windows Task Manager.
- Kept in-game durations visible by compacting long source-account badges sooner on narrow friend cards.
- Fixed the Friends account header showing Riot Client as starting when only its background services were open.
- Added a collapsible current-account panel above the Friends list with live Riot/League status and both ranks, plus cleaner controls and online-friend rank crests.
- Login fallback now types and submits quietly in the background, with the old foreground method kept as an automatic backup.
- Added an optional client cleanup that claims Season and Mayhem rewards and clears the Collection, TFT, notification, and profile dots from the live client, with a one-time cleanup button too.
- The dot cleanup now works quietly in the background: no more window popping to the front or the mouse moving on its own, and it even works while the client is minimized.
- After switching accounts, the cleanup now runs right away and keeps checking during client startup, so most dots never get a chance to appear.
- After a game, the cleanup now checks every few seconds until new rewards and notification dots have settled.
- Automatic cleanup now also catches the stubborn TFT dot that Riot's data never lets us mark as seen (it quietly visits the tab once per client session in the background).
- The manual cleanup button no longer blindly visits already-seen League home, Collection, or TFT tabs.
- League home news, event, and Patch Notes dots are now marked as seen too, including items lower down in the scrolling list.
- Open lobbies now carry over automatically when switching accounts, even when the new account is not friends with the players in the party.
- Made the Friends tab list its source accounts in the same order as your Accounts tab, including sections (accounts without a section come first).

## v1.0.14 - 2026-07-07

**Overview:** Automatically refreshes the Friends tab when opening it while avoiding duplicate refreshes.

**Detailed Patch Notes:**
- Made opening or starting on the Friends tab refresh the merged friendlist, while avoiding duplicate refreshes right after auto-refresh.

## v1.0.13 - 2026-07-06

**Overview:** Introduces the merged multi-account Friends tab with live activity, favorites, lobby invites/joins, and session repair, plus lobby-leave and login-typing improvements when switching accounts.

**Detailed Patch Notes:**
- Added a merged Friends tab that can refresh friends from multiple saved accounts.
- Added source badges so you can see which account(s) know each friend.
- Added richer friend activity: online, mobile, lobby, queue, champ select, in-game info, party size, queue, and who friends are playing with.
- Matched friend status colors closer to the League client: green online/lobby, red away, blue in game.
- Show post-match screens correctly instead of mistaking leftover queue data for a joinable lobby.
- Fixed ARAM Mayhem showing as Brawl and filled in more current mode labels.
- Added Show mobile and Show offline toggles.
- Added optional auto-refresh for the merged Friends tab, defaulting to off and 60 seconds, with the first refresh starting right away when due.
- Added favorites in the merged friend list. Starred friends are saved and shown first when they are visible.
- Made the Friends tab source and refresh details calmer: top source accounts are shown first, extra sources collapse, and aggressive refresh progress stays stable.
- Added lobby invites from the merged friend list while your current account is in a lobby.
- Added open-lobby joins from the merged friend list using the currently logged-in account.
- Added session repair for accounts whose saved friendlist session needs a fresh "Stay signed in" login.
- Made aggressive friend scans hide scan-created fake online states for the source accounts.
- Made account cards refresh and show the current in-game name.
- Made switching leave the current League lobby first so the old account does not stay stuck in the party.
- Added a retry button for login typing during account switches and friend-session repairs.
- Made login typing refocus the Riot login window before clicks and paste steps.

## v1.0.12 - 2026-07-04

**Overview:** Declutters the top bar by moving settings behind a gear button and combining app messages into one notice area.

**Detailed Patch Notes:**
- Cleaned up the top bar with settings behind a gear button.
- Moved app messages into one shared notice area so updates, switch status, and settings notices feel less cluttered.

## v1.0.11 - 2026-07-03

**Overview:** Adds ranked crests to account cards, auto-captures shared settings after games, and makes typed login fallback faster and more reliable.

**Detailed Patch Notes:**
- Added ranked crests to account cards.
- Made typed login fallback faster and more reliable.
- Waited for the real login form before typing so the Riot intro animation does not eat clicks.
- Fixed several account-switch edge cases found during review.
- Auto-captured the shared settings baseline after games while settings sync is enabled.

## v1.0.10 - 2026-06-23

**Overview:** Adds settings sync across accounts and polishes the Appear Offline toolbar button.

**Detailed Patch Notes:**
- Added settings sync across accounts.
- Showed which account the shared settings baseline came from.
- Delayed baseline updates safely if you click them during a game.
- Polished the Appear Offline toolbar icon and active state.

## v1.0.9 - 2026-06-23

**Overview:** Adds Auto Accept and Appear Offline toggles to the toolbar plus a GitHub link in the app menu.

**Detailed Patch Notes:**
- Added Auto Accept from the toolbar.
- Added Appear Offline from the toolbar.
- Added a GitHub button in the app menu.

## v1.0.8 - 2026-06-23

**Overview:** Small wording polish across the app.

**Detailed Patch Notes:**
- Polished wording in the app.

## v1.0.7 - 2026-06-23

**Overview:** Adds a session-capture safety check and fixes downloading pending auto-updates.

**Detailed Patch Notes:**
- Added a safety check before capturing a session into the wrong account.
- Fixed auto-update so enabling it downloads an already-pending update.

## v1.0.6 - 2026-06-23

**Overview:** Adds an OP.GG profile button and a local Electron repair command.

**Detailed Patch Notes:**
- Added an OP.GG profile button next to Porofessor.
- Added a repair command for a missing Electron binary in local installs.

## v1.0.5 - 2026-06-23

**Overview:** Adds a Porofessor live-game button and fixes drag-and-drop flicker in empty sections.

**Detailed Patch Notes:**
- Added a Porofessor live-game button for the current account.
- Fixed flicker when dragging accounts into empty sections.

## v1.0.4 - 2026-06-23

**Overview:** Adds drag-and-drop account reordering and collapsible account sections.

**Detailed Patch Notes:**
- Added drag-and-drop account reordering.
- Added collapsible account sections.

## v1.0.3 - 2026-06-22

**Overview:** Release maintenance.

**Detailed Patch Notes:**
- Release maintenance.

## v1.0.2 - 2026-06-22

**Overview:** Release maintenance and version updates.

**Detailed Patch Notes:**
- Release maintenance and version updates.

## v1.0.1 - 2026-06-22

**Overview:** Enables auto-update by default and finalizes the release publishing setup.

**Detailed Patch Notes:**
- Enabled auto-update by default.
- Switched releases to publish directly instead of as drafts.
- Settled the patch-version release scheme.

## 1.1 - 2026-06-22

**Overview:** Adds GitHub auto-updates with an update banner and manual check controls.

**Detailed Patch Notes:**
- Added GitHub auto-update with an update banner, manual check button, and auto-update toggle.

## 1.0 - 2026-06-22

**Overview:** Initial release polish with better logging, quieter tray switches, a smaller installer, and launch/sign-out fixes.

**Detailed Patch Notes:**
- Added a warning not to use Riot's Sign out button.
- Fixed a stuck "launching League" state.
- Added more useful logs and an Open logs tray action.
- Made tray-initiated switches quieter.
- Reduced installer size.
