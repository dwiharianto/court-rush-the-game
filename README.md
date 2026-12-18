# Court Rush

*Made for the love of tennis. Free for everyone, always.*

Court Rush is a free browser tennis game for anyone who enjoys the sport: a 3D,
broadcast-style singles match against a CPU opponent on clay, grass or hard
courts, in a stadium or at a country club, with tournaments and a two-voice
commentary booth. No ads, no purchases, no accounts and no tracking: settings
and tournament progress stay in your own browser. It's built on the generosity
of others (motion capture shared by researchers, open body models, open-source
voices and code; see Credits), and its own code is open source under the MIT
License, so anyone can learn from it or build on it.

**Play it:** https://dwiharianto.github.io/court-rush-the-game/ (rebuilt from
`main` on every push by `.github/workflows/pages.yml`).

Built with Vite, vanilla JavaScript and Three.js.

```bash
npm install
npm run dev      # play at the printed URL
npm test         # headless rules test, no rendering
npm run tune     # difficulty report: scripted players against each CPU level
npm run build    # static build in dist/
```

## Reactions

Between points the players react. The winner of a point may pump a fist, or crouch and come up with the racket raised and a "come on!" after a break of serve or a long rally; at the end of the match the winner throws both arms up and jumps. The loser of a point they gave away bends over with hands on knees and shakes their head, or drops their head and shoulders; now and then, more often after a double fault, a lost game or a bad run, they slam the racket down onto the court (the umpire gives a racket-abuse warning) and stand with both hands on their head. Losing the match can end in a crouch with the head in the hands. After an error a player may also stand with their hands on their hips, shaking their head; beaten by a fine winner they sometimes tap the strings in applause; losing a point to a net cord gets a shrug. In doubles the partners meet between points: your partner walks over to you and the other pair meet halfway, then they turn to each other and touch hands, a firm low five after a won point and a quick, quiet one after a lost one. Everything resets, racket back in hand, for the next point.

## Graphics

Rendering uses tone mapping that keeps colours true while taming bright highlights, image-based lighting from real-world HDR photos (a park by day, a sunset for evening sessions, night for the floodlights; Poly Haven, CC0, via the @pmndrs/assets package, with most of their colour taken out so the sky does not tint skin and crowds), fine generated surface detail on each court (grit on clay, blades on grass, sand in the acrylic), and a slightly stronger sun for clearer shadows. **Graphics: Low / Medium / High** (pause screen or start screen; touch devices start on Medium):

- **Low:** straight to the screen, 1024 shadows: phones and older computers.
- **Medium:** a gentle glow on the brightest highlights, smoothed edges (SMAA), 2048 shadows.
- **High:** all of that plus ambient occlusion (the soft darkening where things meet), 4096 shadows and full resolution on high-density screens.

Until you pick a level yourself, the game watches the frame rate during play: two 4-second spells in a row under about 40 frames a second drop it one level, with a GRAPHICS note on screen. A level you pick is kept.

To keep draw calls down, the umpire, line judges, ball kids before their bodies load, and the people at the club are each merged into one skinned mesh (`compactFigure` in `src/human.js`): their forty-odd parts are bound rigidly to the joints they hang from and coloured per vertex, so they still animate but draw in one call instead of forty. That took a frame from about 1,100 to 330 draw calls in the stadium and 1,300 to 420 at the club, before shadows and ambient occlusion repeat them.

## Cutscenes

Key moments are cut together like a TV broadcast, with letterbox bars, captions, a quick white flash between shots, a slight handheld drift on the cameras, and the bars sliding away at the end. Play waits meanwhile; Space, Enter, Escape or a click skips.

- **Match won:** the match point again in slow motion (along the sideline, then a cut to a low angle behind whoever struck the last ball, with the sounds played back), then you celebrating ("GAME, SET AND MATCH"), the crowd on its feet, your opponent's reaction, and a result card with the score, aces, winners and longest rally.
- **Title won:** in a tournament or career final, the trophy ceremony comes before the card: the trophy lifted overhead from a low camera, photographers' flashes in the stands, confetti and an ovation, then a crane shot rising away ("CHAMPION").
- **Break of serve:** when you break, the break point again in slow motion, then your celebration ("BREAK OF SERVE").
- **Replays:** after a rally of ten shots or more, its last few seconds again in slow motion from both angles ("REPLAY"), at most every other game.

## Line judges

Ten line judges, the same at both ends: three behind each baseline and one on each sideline in each half. Balls past a baseline are called by that end's baseline judges, wide balls by the sideline judge for that half and side. When a ball is called out (or a serve a fault), the judge for that line throws an arm straight out toward where the ball went as the call is shouted; on a close ball called good, they give the "safe" sign, both arms low in front, palms down.

## Ball kids

Eight ball kids, built from the same bodies and clothes as the players, in orange and navy, the same in each half: two crouched by the net posts and two standing at the back corners. When a point or a fault ends, the dead ball keeps rolling while the server takes a fresh one; the nearest kid runs out (round the net post if the ball is on the other side of the net), crouches, picks it up and runs back with it. Before each point a corner kid at the server's end bounces the server a ball. Balls that fly into the stadium stands are left to the crowd; at the club every ball stays inside the fences, so every ball gets fetched.

## Landing marker

When the CPU hits, a marker on your side of the court shows exactly where the ball will bounce (worked out with the game's own ball physics, net cords included), and an outer ring closes in as the bounce gets near. It only shows for balls coming to you. Turn it on or off on the pause screen.

## Courts

Pick Clay, Grass or Hard court on the start screen. Clay is slow with a high bounce and long slides; grass is fast and low, with shorter slides; hard courts sit in between, with short skids and squeaking shoes. Bounces, slides and stops sound different on each.

Pick the venue too. **Stadium** is the show court: a big hall with packed stands, sponsor boards and a TV camera. **Country club** is an outdoor club court: chain-link fencing with a green windscreen, small aluminium bleachers either side, people standing along the fence, trees swaying all round, a clubhouse with a lunch terrace, flags in the breeze, people strolling on the paths and a club rally going on at the next court. It sounds different as well: open air with little echo, a smaller crowd, birdsong and the faint pock of the next court's rally. At both venues the spectators are the same MakeHuman bodies as the players, simplified to 800 triangles each (`tools/build-crowd.mjs`, using meshoptimizer), with their own clothes, skin and hair colours. They sit back or lean forward between points, clap after good points and get up on their feet, arms in the air, for the big ones.

## Start screen

Pick a mode (Exhibition, Tournament or Career) from the cards at the top; only the settings that apply to that mode are shown below it (court, venue, opponent, match length, or the event in a tournament; a career shows your ranking, record and next match instead). Your player card sits beside the Play button, with Customise. The controls are under How to play, and the story behind the game under About.

## Career

Pick **Career** on the start screen to live a whole career, from a 14-year-old at the Halvik Academy to retirement.

- **Juniors (14 to 17):** junior club events, Junior Opens and the four junior Crowns, with a junior ranking. Bigger events need a better ranking.
- **Eighteen:** choose your road. Turn pro (a strong junior record earns wildcards into bigger events), or go to college (coming next). You can also turn pro early, from 16, against your coach's advice.
- **Pro (18 to retirement):** the Circuit, the Contender Series, the Tour and the four Crowns, with a world ranking. Retire from 30; at 36 the body decides.
- **The calendar:** each season starts on hard courts, then a clay swing, a short grass swing and hard courts to finish, with the four Crowns in that order (Meridian Bay, Porto Velano, Ashbridge, Harbour City). Weeks with more than one event put them on different surfaces, so you choose the court as well as the level.
- **The world:** about 190 invented players who age, improve, peak, decline and retire, and a new generation of juniors every season. Rankings count the last twelve weeks; the rest of each week is simulated.
- **Story:** your coach Rosa Halvik, a rival from your own age group who follows you all the way, and an agent once you turn pro. Your choices (your ambition, how you treat the rival, how you handle a slump) change what they say later.
- **Every event looks different:** hard courts in blue, green, purple or teal; day, golden evening or floodlit night sessions; the stadium's walls, stands and banner in the event's colours; the club's windscreen colour and trees that follow the season (blossom early in the year, autumn colours late); and stands that fill up with the size of the event, from a few dozen at a junior club event to packed for a Crown. The four Crowns keep their own signature looks (Porto Velano in terracotta by day, Ashbridge on grass, Harbour City under the floodlights, Meridian Bay at sunset), in Tournament mode too.
- **Each match:** play it, or simulate it. Opponents play to their rating, so a 14-year-old's first opponents are gentler than Easy and the world's best are tougher than Hard. Opponent strength (Easy, Normal or Hard) and match length are chosen when the career starts.
- **Saving:** the career saves itself on this device. Export it to a file from the Your career page to keep a backup or move it to another device. Quitting a match counts as a loss.

Still to come: college tennis as the alternative road at 18, and player attributes (serve, power, speed, stamina) that grow with training and age and change how you play.

## Your player

Customise player, on the start screen, opens a panel with a close-up of your player: name, body (male or female), shirt, shorts, shoes, headwear, skin tone, hair colour and hair style. Choices are saved on the device. Each match the CPU gets an invented name (never a real player's) and an outfit that does not clash with yours.

## Controls

- Move: arrows or WASD. The direction held at contact aims the shot. Ordinary running is a jog at 84% of top speed; hold Shift to sprint flat out, which uses stamina about 70% faster (on touch, push the stick right out to its rim). Save the sprint for the wide and short balls. The CPU runs the same way: it jogs back into position and to balls within about a metre, and sprints (tiring faster) to anything further.
- Space: drive (an overhead smash on a high ball). J: flat drive. K: slice. L: lob.
- Flat drive: hit through the ball with little spin. It is about 13% faster, crosses lower over the net and skids on through the bounce, but with nothing pulling it down it carries more risk of going long, wide or into the tape (less when perfectly timed). The CPU flattens out some of its attacking balls too.
- Serve types: Space is the all-round serve (more topspin on a second serve). J is a big flat serve, the fastest and most aces but the most faults. K is a slice that curves away toward the sideline with real sidespin and stays low after the bounce. L is a kick: a high, safe arc over the net and a bounce that climbs above the shoulder. The CPU mixes them too, and kicks most second serves.
- Footwork: where you meet the ball matters as much as timing. A ball about an arm's length beside you, between knee and shoulder height, hit from set feet, is a clean strike. Jammed (into the body), stretched (near the edge of reach), very low or high balls, and shots hit at a sprint lose pace, spread wider, land shorter and clip the tape more often; the timing note names the problem (JAMMED, STRETCHED, LOW BALL, HIGH BALL, ON THE RUN). Sliding into a shot halves the on-the-run penalty. The CPU plays by the same rules, so a ball at its body jams it too. Being set (ready stance, nearly still) as the opponent swings gives a quicker first step for a moment. Tuning lives in `FOOTWORK` in `src/config.js`.
- Power: hold the shot key to charge (the meter fills in about 0.8 s), release to swing; the swing starts on release, so time the release. A tap plays a normal shot. More power hits up to about 18% faster but spreads the errors (direction, depth, the net), much less so with perfect timing; you move slower while charging. Serve: hold the key through the toss and release at the top for a big serve (pressing twice still works, at normal power). Lobs and drop volleys are touch shots and ignore power.
- Forehand or backhand (two-handed) is picked from which side the ball arrives on.
- At the net (inside about 8.5 m), a ball that has not bounced is volleyed. Space volleys, K plays a drop volley. Hold left or right and back together for an angled volley: slower, landing short near the sideline.
- Approach shots: a groundstroke played from inside the court (within about 9 m of the net) with forward held lands deep (about 10.4 m past the net) with a little less spread, and gives about 1.3 s of 12% quicker running to follow it in to the net.
- Momentum: each player carries a hidden mood that a run of points and games lifts (breaks and big points more) and losing drops, drifting back toward even every point. It is kept small: a rattled CPU nets and sprays a little more, a confident one a little less, and your own aim tightens slightly on a bad run. It shows in the body: heads drop and shoulders sag on a bad run, more fist pumps on a good one, and the HUD calls "ON A ROLL".
- Sliding happens only at the end of a real chase: swinging after running flat out slides into the shot, and braking out of a long sprint slides to a stop. Short moves and reversals stop on your feet.
- How the CPU plays: it reads the rally. Stretched, it defends high and deep through the middle (often with slice); a short ball it attacks into the corner; with you pulled wide it hits into the open court, and now and then it goes back behind you as you sprint across; with you camped far behind the baseline it may try a drop shot; after its own serve it goes for the open court. Otherwise it works deep crosscourt and learns your weaker wing during the match (from how cleanly you hit off each side; it assumes the backhand at first). It serves wide or down the T, sometimes into the body, and kicks second serves in towards your weaker side. On game points a Hard CPU builds in margin and plays better; an Easy one tightens up and misses more. How often it plays the smart shot rather than a plain rally ball is the level's `tactics` (about 20% on Easy, 60% Normal, 85% Hard).
- Wind (country club): a breeze from one direction for the match, its strength shifting a little from point to point; the scoreboard shows its speed and an arrow the way it blows (as seen from your end), and the club flags fly with it. Shots are aimed for still air, so into the wind the ball lands shorter, with it longer, and a crosswind drifts it sideways. The landing marker allows for it. The stadium is indoors: no wind. Tuning is `WIND` in `src/config.js`.
- The court wears in as a match goes on, where the players actually move: grass is worn down to brown dirt behind the baselines, clay gets scuffed, hard courts pick up rubber marks where shoes are planted to push off, and on clay every ball leaves a mark that stays for the rest of the match. A new match starts on a fresh court. Tuning is `WEAR` in `src/scene.js`.
- Sweat: shirts soak through during a match, first down the spine, then under the arms and on the chest, faster for a player who runs hard (cosmetic only). Tuning is `sweatBase`, `sweatRun` and `sweatMax` in `STAMINA`, and the look is `sweatDark` and `sweatGloss` in `src/rig.js`.
- Lunges: a ball near the edge of reach turns the stroke into a lunge, with the feet wide, the outside knee bent and the body leaning out to the ball (`lungeFrom` and `lungeFull` in `ANIM`).
- Slice looks like slice: the arm plays a stretched-out version of the captured volley on that side, so the racket starts high and cuts down through the ball to a long, low finish out in front. The backhand slice is one-handed: the free hand lets go and swings back for balance.
- Tosses vary: each one goes a little higher or lower and further in front or to the side, and the serve is timed against that toss's own top. Now and then a toss goes astray; hit it and the serve is wider and softer, or let it drop and toss again (the CPU always lets those drop). Tuning: `tossVary`, `tossDrift`, `badToss` and the rest in `SERVE`.
- Clouds at the club: on day and evening sessions a cloud drifts over the sun every minute or so, softening and dimming the light for a few seconds (`CLOUDS` in `src/scene.js`).
- Diving: swing at a ball that is about to pass just beyond your reach and you dive for it. It gets the ball back, but only as a short, weak shot, and you are on the ground for about a second. The CPU dives too, more willingly on harder levels.
- Line calls and challenges: on a ball within a few centimetres of a line, the line judge sometimes gets it wrong. Press C right after any line call you disagree with (a CHALLENGE button also pops up after close calls, the ones that may be wrong): an 'out' on your shot during the pause after it, or a ball of your opponent's called good straight away (play stops). Ball tracking shows the mark against the line. An overturned 'out' replays the point; a ball that was really out wins you the point; if you stopped play and the call stands, you lose the point. You have 3 unsuccessful challenges per match. If there is nothing to challenge, it is too late, or you have none left, a message says so. The CPU challenges too.
- Stamina: the bar under each name on the scoreboard. Sprinting, sliding, diving, big shots and serves use it; standing still, the breaks between points and each change of ends after a game bring it back. Below about 60% a player gets gradually slower, accelerates less and hits softer and less accurately (green, then yellow, then red). Tired players slump and breathe hard, and a spent one rests hands on knees between points. Easy CPUs tire fastest, Hard ones slowest.
- Mistimed shots can fly low and clip the tape: a net cord may trickle over or drop back. A serve that clips the net and lands in the box is a let and is replayed.
- Serve: press once to toss, again near the top of the toss.
- Match statistics show on the pause screen and when the match ends: points won, aces, double faults, first serve percentage, points won on first and second serve, fastest serve, break points, winners, unforced and forced errors, net points, distance run, dives, challenges, longest rally and match time. An error counts as forced when it was played diving, sliding or at full stretch.
- Modes: Exhibition (a single match on the court you pick) or Tournament: an eight-player knockout draw at one of three invented events (Porto Velano Open on clay, Ashbridge Lawn Championships on grass, Harbour City Masters on hard court) against seven seeded CPU opponents with invented names. Win the quarter-final, semi-final and final; the final is played one difficulty level up. The rest of the draw is simulated, the bracket shows on the menu, and progress is saved on the device so a tournament can be continued later (or abandoned). Match length: short (first to 3 games), one set (first to 6) or a full best-of-3-sets match. Sets are won by 2 games, with a tiebreak at 6-6 (first to 7 points, win by 2; first to 5 in short sets), and the scoreboard shows each finished set. Players change ends after the odd games of a set (and every 6 points of a tiebreak): the wind turns round with them, and they get a longer rest at a change of ends and between sets than after other games.
- Doubles (exhibition): pick Doubles under Format to play with a CPU partner in your colours against two CPU opponents (all invented names), at the chosen difficulty. The doubles alleys are in after the serve. Partners serve in turn (you, an opponent, your partner, their partner), and each player receives on one side of the court: you take the deuce court, your partner the ad court. The server's partner starts at the net and the receiver's on the service line. The CPU players play one up and one back, each covering a half and leaning toward the ball; whoever can reach a ball first takes it, the receiver always takes the serve, and your partner leaves you any ball you can get to. Partners never run through each other. Points, games, stats and momentum belong to the team; both partners react, sit together on their bench at changeovers, and the scoreboard shows both names. Each CPU player uses the singles brain, shown the court from its own side. Tournaments and the career are still singles.
- Between games: at a change of ends after the third game and every other game after it, and at every set break, the players walk to their benches beside the umpire's chair, sit, drink, towel off and walk back, filmed as a short broadcast sequence (Space, a click or HIT skips it). Between sets a card shows the match stats so far: first serves in, aces, double faults, winners, unforced errors, net points and break points. New balls come in after the first 7 games and every 9 after that, called by the umpire; a new ball is a brighter yellow that dulls game by game. After a long rally the CPU may walk to the back corner for its towel before the next point.
- Commentary: a two-person booth. The play-by-play voice calls the moment and the analyst follows up, sometimes with a reply: an opening (the round in tournaments and a preview of the surface), aces, double faults, winners (volleys and smashes too), long rallies, errors (long, wide, into the net), net cords, dives, big serves, break points (converted or saved), breaks of serve, deuce, runs of games, score summaries after games ("Four games to two" with a reaction), match and championship points, challenges and their verdicts, tired players, a little chat while a server takes their time, and the end of the match. They talk between points, finish their sentence and fall quiet when the next serve is struck, never talk over the umpire, and never use names, so they work with any player name. V (or the pause screen) turns commentary on or off.
- P or Esc pauses. The game also pauses when the tab loses focus. M turns sound on or off.
- Touch devices get a stick and HIT, FLAT, SLICE, LOB buttons.

## Code

| Module | What it does |
| --- | --- |
| `src/config.js` | Every tuning number, including CPU difficulty levels |
| `src/scene.js` | Court, net, stadium, lighting, camera, ball view |
| `src/club.js` | The country club venue |
| `src/career.js` | Career mode logic: the invented world, ageing, calendar, rankings, draws, simulation |
| `src/story.js` | The career's story: coach, rival and agent, cards and choices |
| `src/careerui.js` | The career hub screen and story cards |
| `src/graphics.js` | Rendering: tone mapping, post-processing (ambient occlusion, glow, SMAA), quality levels |
| `src/cutscene.js` | Cutscenes: shots, cinematic camera, letterbox and captions, trophy and confetti |
| `src/themes.js` | Each event's look: court colours, time of day, venue colours, crowd size |
| `src/crowd.js` | Spectators: the player bodies baked into crowd poses and drawn instanced |
| `src/gfx.js` | Small texture and mesh helpers |
| `src/human.js` | Figure builder and procedural animation behind `setPose` / `update` |
| `src/ball.js` | Fixed-step ball physics and shot planning |
| `src/rules.js` | Court tests and scoring |
| `src/ai.js` | CPU opponent |
| `src/input.js` | Keyboard and touch |
| `src/hud.js` | Scoreboard, messages, start screen |
| `src/audio.js` | Match sound: ball strikes, bounces, net, slides, stadium reverb, crowd bed and applause |
| `src/soundgen.js` | Builds the crowd bed, applause, whistles and reverb as sample buffers at startup |
| `src/main.js` | Headless game core (`createGame`) and the browser loop |
| `test/` | Scripted player, rules test, difficulty report |

## Credits

Every player moves in their own way. A style drawn from their name sets how low they stand and how quickly they bounce on their toes, how they carry the racket when running, how big the finish of their strokes is, and how many times they bounce the ball before serving. No two swings are quite alike: after contact the finish turns, rises and drives a little differently each time. They breathe, faster when tired, and between points they fall into small habits (straightening the strings, a wipe of the brow with the wristband, pushing the hair back off the forehead, a spin of the racket in the hand, a twist of the back, a look up, a few quick steps on the toes), each player favouring their own. They keep their eyes on the ball: standing, moving about and between strokes the head turns to follow it (the receiver watches the server's toss), and a ponytail swings behind the head on its own spring, lagging the turns and settling back. All of this is drawn only; the game's play is unchanged.

The player bodies are built from MakeHuman data: the hm08 base mesh, the default skeleton and skin weights, and the targets that shape a tennis player's build: young, muscular and lean, with broad shoulders and a V-shaped back, a trim waist, strong thighs and calves, and a racket arm visibly stronger than the other (MakeHuman's macro, measure, torso and arms-and-legs targets). All of it is CC0 1.0 (public domain), released by the MakeHuman team (makehumancommunity.org) in 2020. The skin carries a detail texture made by `tools/prepare-skin.py` from MakeHuman's young skin textures (tone removed, so each player's own skin colour shows through), and the faces move: MakeHuman's facial expression units are mixed into a smile, a shout, a grimace, a sad face and a blink, stored as morph targets and driven by the player's moments (blinks every few seconds, a grimace on a hard stroke, a shout with a clenched fist, a smile holding the trophy). `tools/fetch-makehuman.sh` downloads it and `tools/build-bodies.mjs` turns it into `src/assets/body-male.json` and `body-female.json`; `src/rig.js` drives those bodies with the game's own poses. The players dress as players do today. The outfits are put together by the same tool from MakeHuman CC0 assets (the ara3d-data npm package): a fitted performance crew shirt (the tee from male_casualsuit06, refitted close to the body and easing out a little toward the hem) over shorts cut from its trousers just above the knee, or the shirt cut sleeveless into a close-fitting tank tucked into a pleated skirt that the tool makes around the hips, over ball shorts (choose Shorts or Skirt under Bottoms). Kits have contrast trim: a collar and cuffs (or armholes) on the top, a hem band on the shorts, a waistband and hem band on the skirt, in a colour picked to go with the kit (the other garment's colour when it stands out, else white or near-black). The tool stores each trim as a distance from its edge, so the game draws it crisp per pixel on a coarse mesh. The fabric has the soft sheen of a technical knit, and the dark parts of the trainers (heel, stripes) take an accent colour from the kit. The shorts and skirt take a plain patch of the tee's fabric, so there is no denim. Trainers with socks (shoes05) and hair (short02, ponytail01, afro01) are MakeHuman assets too, fitted to each body and slimmed by `tools/prepare-textures.py` (needs Pillow). Caps, visors and headbands are made in code and fitted to each head (measured slice by slice, over the hair where it is worn): a six-panel cap with a button and a curved brim, a deep visor band, a terry headband. The racket is made in code as a modern frame: a beam deeper than it is wide swept round the head and down an open throat, a gloss finish, a bumper guard, a 16 x 19 string bed with a dampener, and an octagonal handle with an overgrip and a butt cap. `dev/hats.html` and `dev/racket.html` preview them; `dev/portrait.html` shows a player from four sides with any kit, habit or reaction. The shirt and shorts move with simple cloth physics, run in the vertex shader on top of the skinning (`createCloth` in `src/rig.js`): the hems sit a little off the body, lag behind on damped springs when the player accelerates, stops or changes direction, trail in the wind when running, twist behind the hips and torso on strokes and turns, and ripple slightly at speed.

The players' walking, running, sprinting and backpedalling come from motion capture: takes from the Bandai Namco Research Motion Dataset by Bandai Namco Research Inc. (https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset), licensed CC BY-NC 4.0. `tools/fetch-mocap.sh` downloads the five takes used and `tools/build-mocap.mjs` (with `tools/bvh.mjs`) cuts one gait cycle from each and retargets it onto the game's pose keys, writing `src/assets/mocap.js`. Slides, the split step and side shuffles are animated in code. Because that dataset is licensed non-commercial (NC), Court Rush is a free, non-commercial game: no sales, ads or paid extras while it uses these takes.

The umpire and line judge calls ("Out!", "Fault!", "Let!", "Correction!") are short recorded clips in `src/assets/calls.js`, rendered by `tools/build-calls.py` with Piper (piper-tts 1.8), an open-source neural text-to-speech engine (GPL-3.0; the engine is only used offline to render the clips and is not part of the game), using its en-us-libritts-high voice model trained on LibriTTS by H. Zen et al. (https://www.openslr.org/60/, CC BY 4.0). They play through the game's own audio, so they work in every browser; the browser's speech voice is only a fallback. The commentary (`src/assets/commentary.js`: quick one-liners in both voices plus 47 two- and three-line exchanges and the opening and score lines, speakers 272 (play-by-play) and 314 (analyst) of the same model) is rendered the same way by `tools/build-commentary.py` and stored as MP3 (needs ffmpeg).

The strokes and the serve come from motion capture too: takes from Tennis-MoCap, "A tennis action dataset: competitive performance of Caldas-Colombia tennis players" by J. D. Pulgarin-Giraldo, S. Garcia-Vega, L. G. Melo-Betancourt, S. Ramos-Bermudez, A. M. Alvarez-Meza and G. Castellanos (https://github.com/jdpulgarin/Tennis-MoCap), licensed CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/). See also Pulgarin-Giraldo et al., "A Similarity Indicator for Differentiating Kinematic Performance Between Qualified Tennis Players", LNCS 10125, 2017. `tools/fetch-strokes.sh` downloads the six takes used (forehand, two-handed backhand, both volleys, smash, serve) and `tools/build-strokes.mjs` picks a clean repetition of each, retargets it onto the game's pose keys, works out the racket's direction from the captured wrist, and fits it to the game's swing timing, writing `src/assets/strokes.js`. That file is adapted from Tennis-MoCap and is shared under the same CC BY-SA 3.0 licence. In the game the racket arm also reaches for the ball around contact, and the racket's roll in the hand and the left hand's grip on two-handed shots come from the earlier hand-made clips. CC BY-SA allows commercial use; what it asks is credit and that adaptations of the data stay under the same licence.

## Licence

The game's code is MIT licensed; the third-party data keeps its own licence
(non-commercial for the running motion capture, share-alike for the strokes).
See `LICENSE` and the credits above.
