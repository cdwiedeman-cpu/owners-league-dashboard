/* GENERATED FILE -- DO NOT EDIT.
 * Built by code/worker/build_worker.py from three sources that are edited instead:
 *   code/peloton.js       who wins a contested team. The one resolver, shared with the page.
 *   code/board.js         the four league facts the resolver is handed. Also shared.
 *   code/worker/worker.js this back end's own handlers.
 * Editing this file means the next build silently throws your change away.
 */

const WORKER_BUILD = {id: '0d70bf6ed65b', at: '2026-12-08 06:02 UTC'};


/* ===== peloton.js ===== */
/* THE PELOTON RESOLVER — the one implementation, used by three things.
 *
 *   1. Owners_League_Trades_SANDBOX.html   (Casey testing scenarios against a copy)
 *   2. the Apps Script that runs for real at 4:00pm AZ Monday
 *   3. test_peloton.js
 *
 * It is deliberately PURE: no DOM, no network, no clock of its own, no randomness of its own.
 * Everything it needs arrives in its arguments and everything it decides comes back in its
 * return value. That is what lets the same file run in a browser and on Google's servers, and
 * it is what lets a suite drive it. A resolver that reads the clock cannot be tested on a
 * Monday in December.
 *
 * TWO STORES OF ONE FACT IS HOW THEY DISAGREE. If the sandbox resolved trades one way and the
 * live script another, Casey would test one system and run a different one — which is worse
 * than not testing at all, because it produces confidence rather than doubt.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Peloton = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

var MAX_ROWS  = 10;      // Casey, 9 Sep 2026: "I do think 10 rows is plenty."
/* FIVE. Casey, 9 Sep 2026: "four drops each ... that should be enough." Then, 20 Sep 2026, after
   building his own list: "maybe add a fifth drop option. We only have four. I think we need to
   let it be five, just because I almost hit that limit of four." A list that runs out is a trade
   that does not go through, and the only cost of a longer one is a line on the card.
   THIS IS THE ONE STORE. The page reads P.MAX_DROPS, the settle reads it, and every sentence
   that prints a number prints this one. */
var MAX_DROPS = 5;

/* ---------------------------------------------------------------------------------------------
 * A COIN FLIP THAT CANNOT BE RE-RUN IS NOT AUDITABLE.
 * Math.random() gives an answer nobody can check. This is a seeded generator, so the same week,
 * the same division, the same team and the same seed always produce the same winner — Bob can
 * re-run Monday's peloton in the sandbox on Thursday and get the identical result, which is the
 * only thing that settles an argument about who won Navy.
 * mulberry32: small, fast, well-distributed, and short enough to read.
 * ------------------------------------------------------------------------------------------ */
function hash32(s){
  var h = 2166136261 >>> 0;
  for (var i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function mulberry32(a){
  return function(){
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/* THE KEY IS WHAT THE CONTEST *IS*, NOT WHAT NUMBER IT HAPPENED TO BE.
   It was a running counter, and a counter couples contests that have nothing to do with each
   other: adding one late request for Alabama shifts the number of every contest after it and
   silently re-rolls the winner of each. Casey, 11 Sep 2026, asking about undo-and-rerun: "if he
   had to add another trade manually it wouldn't be the same answer, because you've now entered a
   new variable."  He is right that the contest he changed must be re-drawn -- and wrong only in
   the direction that matters: a contest he did NOT touch should come out the same.
   Round (the row index) plus team identifies a contest uniquely: within one round the entrants
   are grouped BY team, so a team is contested at most once. */
function flipKey(seed, week, div, team, round){
  return String(seed) + '|w' + week + '|' + div + '|' + team + '|r' + round;
}

/* --------------------------------------------------------------------------------------------
 * WHY A ROW ENDED. Every row gets exactly one of these, and every one of them is a sentence the
 * owner can act on. 'failed' with no reason is the thing this list exists to prevent.
 * ----------------------------------------------------------------------------------------- */
var OUTCOME = {
  WON:          'won',            // won a coin flip against other owners
  WON_ALONE:    'won_alone',      // nobody else asked, so no flip happened
  LOST:         'lost',           // lost the coin flip
  STOOD_ASIDE:  'stood_aside',    // had already won a flip this week, so held out of this one
  SKIPPED:      'skipped',        // its condition said not to run
  NO_DROP:      'no_drop',        // every team listed to drop was gone, held, or already used
  OWNED:        'owned',          // the team is not available in this division
  HAVE_IT:      'have_it',        // the owner already holds it
  WRONG_POOL:   'wrong_pool',     // college trades for college, NFL for NFL -- 8/3 is a rule
  JUST_DROPPED: 'just_dropped',   // dropped this week; one trade window has to pass first
  NOT_CLAIMABLE:'not_claimable',  // too few games left to be claimed
  DUPLICATE:    'duplicate',      // an earlier row of this owner's already took this team
  INVALID:      'invalid'         // the row itself does not make sense (bad condition, no pickup)
};
var GOT = {won: 1, won_alone: 1};        // the two endings that mean "you have the team"

/* ---------------------------------------------------------------------------------------------
 * THE LEAGUE STATE the resolver is handed. Nothing is read from anywhere else.
 *   divisions : ['PFD','VFD','SFD']
 *   rosters   : {'PFD|Palma/Wiedeman': ['Navy', ...]}     -- who holds what, per division seat
 *   holdMet   : {'PFD|Palma/Wiedeman': {'Navy': true}}    -- has this team met its 3-game hold
 *   claimOK   : {'Navy': true}         -- enough games LEFT to be picked up (3). Nothing to do
 *                                         with how many it has PLAYED: a team in its first week
 *                                         is claimable, it just cannot be dropped for a while.
 *   claimFrozen:{'Houston': true}      -- returned to the pool less than a week ago. A THIRD
 *                                         rule, with nothing to do with how many games it has
 *                                         left or played: the commissioner's rule makes a
 *                                         dropped team inactive for SEVEN DAYS, so the other
 *                                         owners get a chance to see it is free. `frozenSince`
 *                                         and `frozenUntil` are the two dates a refusal names.
 *   tradeAwayOK:{'Navy': true}         -- a DIFFERENT rule with a DIFFERENT threshold: the team
 *                                         going out must still have at least one regular season
 *                                         game. A team whose season is over is stuck on the
 *                                         roster even though its hold finished months ago, so
 *                                         this cannot be folded into holdMet -- one flag with
 *                                         two meanings gives the owner the wrong reason.
 * A team that is in nobody's roster for a division is FREE in that division and only that one.
 * Casey, 9 Sep 2026: "this is division by division ... separately for another division."
 * ------------------------------------------------------------------------------------------ */
function seatKey(div, seat){ return div + '|' + seat; }

/* LIKE FOR LIKE. From the commissioner's written rules: "Only college teams may be traded for
   college teams and NFL teams for NFL teams, to sustain the 8 college teams / 3 NFL teams
   requirement." FBS and FCS are BOTH college, so the test is NFL-or-not rather than an exact
   pool match. Without this a roster silently stops being 8 and 3, which is not a trade rule so
   much as the shape of the team -- and nothing else in the system would have noticed.
   A team whose pool is unknown does not block the trade: unknown is not "wrong". */
function sameSide(league, a, b){
  var pools = league.pools || {};
  var pa = pools[a], pb = pools[b];
  if (!pa || !pb) return true;
  return (pa === 'NFL') === (pb === 'NFL');
}

function heldBy(league, div, team){
  var pre = div + '|';
  for (var k in league.rosters){
    if (k.slice(0, pre.length) !== pre) continue;
    if ((league.rosters[k] || []).indexOf(team) !== -1) return k.slice(pre.length);
  }
  return null;
}

/* WHICH EARLIER TRADES A CONDITION NAMES.
   Casey, 20 Sep 2026: "I want to do it if I miss trade one, two, or three. So if I miss any one
   of those trades, I still want to do it ... but if I get all three, I don't want to make this
   fourth trade."
   So a condition names a LIST, and it is satisfied when ANY trade on that list ended the named
   way. The old shape stored a single `row`, and lists sent before this change still carry it, so
   both are read here and nowhere else. ONE READER, OR THE PAGE AND THE SETTLE WILL DISAGREE. */
function condRows(c){
  if (!c) return [];
  if (Object.prototype.toString.call(c.rows) === '[object Array]' && c.rows.length){
    var out = [], seen = {};
    for (var i = 0; i < c.rows.length; i++){
      var n = +c.rows[i];
      if (n >= 1 && !seen[n]){ seen[n] = 1; out.push(n); }
    }
    return out.sort(function(a, b){ return a - b; });
  }
  return (+c.row >= 1) ? [+c.row] : [];
}

function validateRow(row, rowNo){
  if (!row || !row.pickup) return 'a row with no team to pick up';
  var c = row.cond || {type: 'always'};
  if (['always', 'won', 'lost'].indexOf(c.type) === -1) return 'unknown condition "' + c.type + '"';
  if (c.type !== 'always'){
    var rs = condRows(c);
    if (!rs.length) return 'a condition with no row number';
    /* A CONDITION CAN ONLY LOOK BACKWARDS. Row 2 asking about row 5 is not a rule, it is a loop:
       row 5 has not run yet, and making it run early would reorder the owner's own priorities. */
    for (var i = 0; i < rs.length; i++){
      if (rs[i] >= rowNo)
        return 'row ' + rowNo + ' asks about row ' + rs[i] + ', which runs later';
    }
  }
  if ((row.drops || []).length > MAX_DROPS) return 'more than ' + MAX_DROPS + ' drops';
  return null;
}

/* The first team on the drop list this seat can actually give up right now. Order is the owner's
   priority, so it is FIRST legal and not best legal. Returns null when there is none, which is
   the 'no_drop' ending: Casey, 9 Sep 2026 -- "if every listed drop is already gone, then the
   owner can't make the trade. They did not provide enough backups, so it fails and you move on." */
function pickDrop(league, key, row, used){
  var roster = league.rosters[key] || [];
  var hold = (league.holdMet || {})[key] || {};
  var drops = row.drops || [];
  /* WHY each name was passed over, so 'no drop left' can say which rule did it rather than
     leaving the owner to guess between four of them. */
  var why = [];
  for (var i = 0; i < drops.length; i++){
    var d = drops[i];
    if (!d) continue;
    if (used[d]){ why.push(d + ' was already used by an earlier request'); continue; }
    if (roster.indexOf(d) === -1){ why.push(d + ' is not on the roster'); continue; }
    if (hold[d] === false){ why.push(d + ' has not finished its hold'); continue; }
    if ((league.tradeAwayOK || {})[d] === false){
      why.push(d + ' has no regular season games left, so it cannot be traded away'); continue;
    }
    if (!sameSide(league, row.pickup, d)){
      why.push(d + ' is not the same kind of team as ' + row.pickup); continue;
    }
    return {drop: d, why: why};
  }
  return {drop: null, why: why};
}

/* ---------------------------------------------------------------------------------------------
 * THE RUN. One division at a time. A TEAM IS SETTLED AT THE MOMENT THE LAST OWNER WHO WANTS IT
 * REACHES IT IN THEIR OWN LIST.
 *
 * Casey, 21 Sep 2026, after the first real test: "Twitchofrier and myself both put in for Yale.
 * I put it in as a no matter what, and it was their first pick. However, it was my third
 * priority pick. If this worked properly, I should have won Harvard because no one else put in
 * for them. I should have won Idaho State because no one else put in for them. And then when it
 * came to Yale, Twitchofrier and myself should have flipped off for that. But the system says
 * that nobody put in for Yale and he automatically won it."
 *
 * IT USED TO RUN ONE ROW INDEX AT A TIME -- every owner's row 1 before anyone's row 2. Under
 * that, a team somebody wanted at row 1 and somebody else at row 3 was never one contest: the
 * row 1 took it alone and the log recorded it as unopposed, which is the sentence he read. The
 * argument for it was that resolving one owner's whole list first would hand them the board.
 * That argument was mine and he never asked for it.
 *
 * SO EACH OWNER WORKS DOWN THEIR OWN LIST IN THEIR OWN ORDER, and a team waits until everyone
 * who has it on a list has arrived at it. Casey's list reaches Harvard, then Idaho State, then
 * Yale; Twitchofrier is sitting on Yale the whole time; and Yale is settled -- as a coin flip
 * between the two of them -- when Casey gets there. His priorities are still spent in his order,
 * so a drop goes to his first choice before his third.
 *
 * A ROW ONLY JOINS A CONTEST IF IT IS LIVE. Casey, same day: "I only flip with Twitchofrier if I
 * have teams still available to drop. And of course you have to apply the three toggle trade
 * rules as well." A row whose condition failed, or that has no team left it is allowed to drop,
 * is answered where it stands and the owner moves on. It never reaches the team, so the flip
 * happens without them.
 *
 * TWO OWNERS CAN WAIT ON EACH OTHER. I want your first choice and you have mine third; you want
 * my first choice and I have yours third. Neither list can move. Casey, 21 Sep 2026: "if the
 * owners end up waiting on each other then the team somebody ranked highest settles first." So
 * when nothing can move, the team with the lowest row number on anyone's list is settled with
 * whoever has reached it, and the lists start moving again.
 *
 * THE STAND-ASIDE RULE IS BETWEEN TWO OWNERS, NOT ACROSS THE WHOLE WEEK.
 * Casey, 10 Sep 2026: "I only get excluded if I won and I'm going up against one of the owners
 * that lost to me in the previous Peloton ... if I win the first Peloton, and then in the second
 * Peloton I am going up against an owner that was not in the first Peloton, then I get to be in
 * that Peloton again."
 *
 * So beating somebody creates a DEBT to that person and to nobody else. Read it as: you beat me,
 * so the next one we both want is mine.
 *   - You are held out of a contest only if somebody you owe is IN that contest.
 *   - Winning against different owners does not hold you out. This was the first reading and it
 *     was wrong: it benched an owner against people who had never lost anything to them.
 *   - The debt is settled the moment the owner you owe GETS A TEAM. Casey's own example: A beats
 *     B, A stands aside while B wins the next one, and then "if team A and team B go for the
 *     same team again in the third Peloton, because they too both won ... there is no exclusion
 *     at that point." Any acquisition settles it, contested or not -- the promise was that B
 *     gets a turn, and B has had one.
 *   - Winning UNCONTESTED creates no debt. Nobody was beaten, so nobody is owed anything.
 *
 * `policy` keeps the earlier reading available as 'any-win' so the two can be compared side by
 * side rather than argued about. 'pairwise' is the rule.
 *
 * THE LAPSE IS A SAFETY NET, NOT A CASE. If every entrant is excluded the exclusion steps aside
 * rather than leaving a team awarded to nobody -- an absence is not an answer. Under 'pairwise'
 * that should be unreachable: beating somebody CLEARS what you owed them, so debts cannot form a
 * closed ring. It stays because "should be unreachable" is a claim about today's rules.
 * ------------------------------------------------------------------------------------------ */
function resolve(opts){
  var league   = opts.league;
  var requests = opts.requests || [];
  var week     = opts.week;
  var seed     = opts.seed == null ? 'RFL' : opts.seed;
  var policy   = opts.policy || 'pairwise';        // or 'any-win', the earlier reading
  /* The window this run belongs to, stamped onto every transaction it produces. The
     resolver does not own a calendar -- whoever calls it does. */
  var win      = opts.window || {};
  /* The league's per-trade fee, stamped onto every transaction this run creates. Null
     means the caller did not say, and a row with no fee is read as the standard rate by
     whatever displays it -- never as zero. */
  var fee      = opts.fee == null ? null : Number(opts.fee);

  /* The resolver never mutates what it was handed. Bob re-running a week must not depend on
     whether he re-ran it before. */
  var rosters = {}, out = {}, log = [];
  for (var k in league.rosters) rosters[k] = (league.rosters[k] || []).slice();
  /* THE WORKING COPY CARRIES EVERY FIELD THE CHECKS READ. `pools` was left off when it was
     added, so sameSide() saw no pools, returned true for everything, and the like-for-like rule
     silently did nothing -- the suite caught it, which is the whole reason it exists. A copy
     built by listing fields by hand goes stale every time a field is added. */
  var work = {};
  for (var f in league) work[f] = league[f];
  work.rosters = rosters;          // the ONLY field this run is allowed to change

  (league.divisions || []).forEach(function (div){
    var reqs = requests.filter(function (r){ return r.div === div; })
                       .slice().sort(function (a, b){ return a.seat < b.seat ? -1 : 1; });
    if (!reqs.length) return;

    /* WHO OWES A TURN TO WHOM. owes['A'] = {'B': 1} means A beat B and has not yet let B have
       one. Beating somebody creates the debt; that person acquiring ANY team settles it. */
    var owes = {};
    var used = {};            // seat -> {team: true} drops already spent
    var dropped = {};         // team -> why, once it has left a roster THIS run
    var contestNo = 0;
    var settle = function(seat){                  // this seat got a team: nobody owes them now
      for (var s in owes) delete owes[s][seat];
    };
    var blockedBy = function(seat, present){      // who, in THIS contest, is this seat holding up
      var d = owes[seat] || {}, out = [];
      present.forEach(function(x){ if (x !== seat && d[x]) out.push(x); });
      return out;
    };

    reqs.forEach(function (r){ out[seatKey(div, r.seat)] = []; used[r.seat] = {}; });

    /* WHERE EACH OWNER HAS GOT TO IN THEIR OWN LIST. A row is answered where it stands and the
       pointer moves on; a row that wants a team the owner can actually have WAITS there until
       everybody else who wants that team has arrived. */
    var ptr = {};
    reqs.forEach(function (r){ ptr[r.seat] = 0; });

    /* Does this seat still have team T ahead of it? Conservatively yes if any row from its
       pointer onward names T -- a row that turns out to be skipped or undroppable simply passes
       by, and the contest then happens without it. Reading it any other way would need to know
       the answer to a later row before settling an earlier one. */
    var canReach = function (r, team){
      var rows = r.rows || [];
      for (var j = ptr[r.seat]; j < MAX_ROWS; j++){
        if (rows[j] && rows[j].pickup === team) return true;
      }
      return false;
    };

    /* A LOOP THAT MOVES SOMETHING EVERY TIME ROUND, OR SAYS SO. Each pass either answers a row,
       settles a team, or breaks a deadlock. The guard is a claim about that, not a hope. */
    var passes = 0, maxPasses = MAX_ROWS * reqs.length + reqs.length + 10;
    while (true){
      if (++passes > maxPasses) break;
      var live = [];

      reqs.forEach(function (r){
        var key = seatKey(div, r.seat);
        /* WALK THIS SEAT FORWARD until it is either finished or waiting on a team. */
        while (ptr[r.seat] < MAX_ROWS){
        var idx = ptr[r.seat];
        var row = (r.rows || [])[idx];
        /* A HOLE IS NOT THE END OF THE LIST. A list can have an empty row 1 and a real row 2 --
           the page allows it and the old run, which took one row index at a time, handled it by
           simply having nothing to do that round. Reading a hole as the end threw away every row
           after it, and a seat whose first row was empty came back with no result at all. */
        if (!row){ ptr[r.seat]++; continue; }
        var res = {row: idx + 1, pickup: row.pickup, drop: null, cond: row.cond || {type: 'always'}};

        var bad = validateRow(row, idx + 1);
        if (bad){ res.outcome = OUTCOME.INVALID; res.detail = bad; out[key][idx] = res; { ptr[r.seat]++; continue; } }

        /* THE CONDITION. "lost" means DID NOT GET IT, for any reason -- lost the flip, stood
           aside, never ran, ran out of drops. Reading it as "contested and lost" would let a
           skipped row silently freeze every row hanging off it. */
        var c = res.cond;
        if (c.type !== 'always'){
          /* ANY, NOT ALL. A condition naming several earlier rows is satisfied as soon as ONE of
             them ended the named way. "Only if I lose trade 1, 2 or 3" runs when any of the three
             was missed, and is skipped only when all three came through. */
          var rs = condRows(c);
          var hit = false;
          for (var ri = 0; ri < rs.length; ri++){
            var earlier = out[key][rs[ri] - 1];
            var gotIt = !!(earlier && GOT[earlier.outcome]);
            if (c.type === 'won' ? gotIt : !gotIt){ hit = true; break; }
          }
          if (!hit){
            var which = rs.length === 1 ? 'row ' + rs[0]
                      : 'any of rows ' + rs.slice(0, -1).join(', ') + ' or ' + rs[rs.length - 1];
            res.outcome = OUTCOME.SKIPPED;
            res.detail = c.type === 'won'
              ? 'set to run only if ' + which + ' came through, and '
                + (rs.length === 1 ? 'it did not' : 'none of them did')
              : 'set to run only if ' + which + ' did not come through, and '
                + (rs.length === 1 ? 'it did' : 'all of them did');
            out[key][idx] = res; { ptr[r.seat]++; continue; }
          }
        }

        var already = out[key].some(function (p){ return p && GOT[p.outcome] && p.pickup === row.pickup; });
        if (already){ res.outcome = OUTCOME.DUPLICATE; out[key][idx] = res; { ptr[r.seat]++; continue; } }

        if ((rosters[key] || []).indexOf(row.pickup) !== -1){
          res.outcome = OUTCOME.HAVE_IT; out[key][idx] = res; { ptr[r.seat]++; continue; }
        }
        var holder = heldBy(work, div, row.pickup);
        if (holder){ res.outcome = OUTCOME.OWNED; res.detail = holder; out[key][idx] = res; { ptr[r.seat]++; continue; } }
        if ((league.claimOK || {})[row.pickup] === false){
          res.outcome = OUTCOME.NOT_CLAIMABLE; out[key][idx] = res; { ptr[r.seat]++; continue; }
        }
        if (dropped[row.pickup]){
          /* DROPPED THIS WEEK. From the commissioner's rules: a dropped team is frozen for a
             game before anybody can pick it up. Inside one Monday that is absolute -- nothing
             has been played between the two rows. */
          res.outcome = OUTCOME.JUST_DROPPED; res.detail = dropped[row.pickup];
          out[key][idx] = res; { ptr[r.seat]++; continue; }
        }
        if ((league.claimFrozen || {})[row.pickup]){
          /* DROPPED LESS THAN A WEEK AGO. The same rule as the block above and the other half of
             it: `dropped` only knows about this afternoon, so a team returned to the pool last
             Wednesday was claimable by anybody until 2 Nov 2026. `Board.build` decides it, so
             the form and the settle read one answer. */
          res.outcome = OUTCOME.JUST_DROPPED;
          res.detail = 'dropped on ' + ((league.frozenSince || {})[row.pickup] || '?')
            + ', so it cannot be picked up until the next trade window, from '
            + ((league.frozenUntil || {})[row.pickup] || '?');
          out[key][idx] = res; { ptr[r.seat]++; continue; }
        }
        var pick = pickDrop(work, key, row, used[r.seat]);
        if (!pick.drop){
          /* THE POOL RULE GETS ITS OWN ANSWER when that is the only thing standing in the way.
             "No drop left" and "you offered an NFL team for a college team" are different
             mistakes and the owner fixes them differently. */
          var onlyPool = pick.why.length
            && pick.why.every(function(w){ return /not the same kind of team/.test(w); });
          res.outcome = onlyPool ? OUTCOME.WRONG_POOL : OUTCOME.NO_DROP;
          res.detail = pick.why.join('; ');
          out[key][idx] = res; { ptr[r.seat]++; continue; }
        }
        var drop = pick.drop;

        res.drop = drop;
        /* THIS SEAT IS NOW WAITING ON THIS TEAM. It does not move again until the team is
           settled, which is what lets a later row meet an earlier one. */
        live.push({seat: r.seat, key: key, res: res, idx: idx});
        out[key][idx] = res;
        break;
        }
      });

      if (!live.length) break;                       // every list is finished

      /* Group the waiting rows by the team they want. Sorted, so the order of contests is the
         same on every machine that runs this. */
      var byTeam = {};
      live.forEach(function (e){ (byTeam[e.res.pickup] = byTeam[e.res.pickup] || []).push(e); });

      /* WHICH TEAMS ARE READY. A team is ready when everybody who still has it ahead of them is
         waiting on it right now. Anyone else with that team further down their list holds it up
         until they arrive, which is the whole rule. */
      var teams = Object.keys(byTeam).sort();
      var ready = teams.filter(function (team){
        return reqs.every(function (r){
          if (!canReach(r, team)) return true;                       // it is not on their list
          return byTeam[team].some(function (e){ return e.seat === r.seat; });
        });
      });

      /* NOBODY CAN MOVE. Casey, 21 Sep 2026: "if the owners end up waiting on each other then
         the team somebody ranked highest settles first." Lowest row number wins, and the team
         name breaks a tie so every machine breaks it the same way. */
      var deadlock = false;
      if (!ready.length){
        deadlock = true;
        var best = null;
        teams.forEach(function (team){
          var lowest = Math.min.apply(null, byTeam[team].map(function (e){ return e.res.row; }));
          if (!best || lowest < best.row || (lowest === best.row && team < best.team)){
            best = {team: team, row: lowest};
          }
        });
        ready = [best.team];
      }

      ready.forEach(function (team){
        var entrants = byTeam[team];
        entrants.forEach(function (e){ ptr[e.seat] = e.idx + 1; });   // these lists move on
        if (deadlock) entrants.forEach(function (e){ e.res.deadlock = true; });
        var award = function (e, outcome, entrantNames){
          e.res.outcome = outcome;
          e.res.entrants = entrantNames;
          var roster = rosters[e.key];
          var at = roster.indexOf(e.res.drop);
          if (at !== -1) roster.splice(at, 1);
          roster.push(team);
          used[e.seat][e.res.drop] = true;
          dropped[e.res.drop] = e.seat + ' dropped it earlier the same afternoon';
          /* GETTING A TEAM SETTLES WHAT ANYONE OWED YOU. Casey, 10 Sep 2026: A beats B, stands
             aside while B wins the next one, and by the third they are level again. Any
             acquisition settles it -- the promise was that B gets a turn, and B has had one. */
          settle(e.seat);
          /* THE LOG ROW *IS* A TRANSACTION ROW. The Transactions tab already lists every trade
             and what each owner owes at the league's per-trade fee; it reads `owner`, `out`,
             `in`, `div`, `window` and `effective`. Emitting anything else here would mean a
             translation step somewhere, and a translation step is a second place the same fact
             is written down. Casey, 10 Sep 2026: "as a trade commits ... you're tying that to
             update the transactions tab to keep track of the trades that have happened as well
             as what each owner owes." */
          /* THE FEE IS RECORDED ON THE ROW, not counted from the rows later. A trade won here
             is a transaction the owner made, so it carries the league's fee; a commissioner's
             correction move is not, and carries zero. The caller supplies the rate rather than
             the resolver knowing it — the rate is a league rule and this file is not where
             league rules live. */
          log.push({div: div, week: week, owner: e.seat, row: e.res.row,
                    'in': team, out: e.res.drop,
                    how: entrantNames.length > 1 ? 'coin flip' : 'unopposed',
                    contested: entrantNames.length > 1, fee: fee,
                    window: win.label || null, effective: win.effective || null});
        };

        if (entrants.length === 1){
          entrants[0].res.asked = [entrants[0].seat];
          entrants[0].res.aside = [];
          award(entrants[0], OUTCOME.WON_ALONE, [entrants[0].seat]);
          return;
        }

        contestNo++;
        /* THREE LISTS, NOT ONE. `asked` is everybody who put this team on their list; `drawn` is
           who was actually in the coin flip; `aside` is who was held out of it. They used to be
           the same array, and the winner was therefore told "you won the coin flip against Dos
           Pigs and Twitchell/Fryer" when Twitchell/Fryer had stood aside and was never in it.
           Casey, 11 Sep 2026: "because Twitchell Fryer won, they're not eligible to be part of
           round two for that same team, so they should not have been in that second peloton."
           The DRAW was right the whole time; the sentence beside it was not, which is the worse
           of the two -- an owner can only check the rule through what he is told. */
        var names = entrants.map(function (e){ return e.seat; });
        /* PAIRWISE. You are held out only if somebody you owe is in THIS contest -- not because
           you won something earlier against people who are not here. */
        var held = {};
        entrants.forEach(function (e){
          var by = policy === 'any-win' ? (owes[e.seat] && Object.keys(owes[e.seat]).length
                                           ? ['an earlier contest'] : [])
                                        : blockedBy(e.seat, names);
          if (by.length) held[e.seat] = by;
        });
        var eligible = entrants.filter(function (e){ return !held[e.seat]; });
        /* Every entrant held out: the exclusion has nobody left to protect, so it steps aside
           rather than leaving the team unawarded. An absence is not an answer. */
        var lapsed = false;
        if (!eligible.length){ eligible = entrants; lapsed = true; held = {}; }

        /* A TEAM IS CONTESTED AT MOST ONCE A WEEK NOW, so the team names the contest on its own
           and the draw does not move when an unrelated row is added somewhere else in the week.
           Casey, 10 Sep 2026, on a counter that coupled contests: "a contest he did NOT touch
           should come out the same." */
        var rnd = mulberry32(hash32(flipKey(seed, week, div, team, 0)));
        var winner = eligible[Math.floor(rnd() * eligible.length)] || eligible[0];

        var drawn = eligible.map(function (e){ return e.seat; });
        var aside = entrants.filter(function (e){ return held[e.seat]; })
                            .map(function (e){ return {seat: e.seat, owedTo: held[e.seat]}; });
        entrants.forEach(function (e){
          if (e === winner) return;
          e.res.outcome = held[e.seat] ? OUTCOME.STOOD_ASIDE : OUTCOME.LOST;
          e.res.owedTo = held[e.seat] || null;      // who this seat was standing aside FOR
          e.res.entrants = drawn;                   // who was IN the coin flip
          e.res.asked = names;                      // who put the team on a list
          e.res.aside = aside;                      // who was held out of it, and for whom
          e.res.winner = winner.seat;
          e.res.contest = contestNo;
        });
        /* THE LOG READS ITS `how` AND `contested` OFF THIS, so it has to be the drawn list: two
           owners ask, one stands aside, and the remaining one did not win a coin flip. */
        award(winner, OUTCOME.WON, drawn);
        winner.res.asked = names;
        winner.res.aside = aside;
        winner.res.contest = contestNo;
        winner.res.lapsed = lapsed;
        /* The winner now owes everyone they actually BEAT. Nobody who stood aside was beaten, so
           no debt is created towards them. */
        owes[winner.seat] = owes[winner.seat] || {};
        entrants.forEach(function (e){
          if (e !== winner && !held[e.seat]) owes[winner.seat][e.seat] = 1;
        });
      });
    }
  });

  return {rosters: rosters, results: out, log: log, week: week, seed: seed, policy: policy};
}

/* ---------------------------------------------------------------------------------------------
 * FIRST COME, FIRST SERVED — Monday 4:00pm AZ to Tuesday 5:00pm AZ. No flip, no queue: it either
 * works right now or it says why. Same checks as a peloton row, so the two can never disagree
 * about whether a trade was legal.
 * ------------------------------------------------------------------------------------------ */
function claim(opts){
  var league = opts.league, div = opts.div, seat = opts.seat;
  var key = seatKey(div, seat);
  var row = {pickup: opts.pickup, drops: opts.drops || [], cond: {type: 'always'}};
  var res = {row: null, pickup: opts.pickup, drop: null};

  var bad = validateRow(row, 1);
  if (bad){ res.outcome = OUTCOME.INVALID; res.detail = bad; return res; }
  if ((league.rosters[key] || []).indexOf(row.pickup) !== -1){ res.outcome = OUTCOME.HAVE_IT; return res; }
  var holder = heldBy(league, div, row.pickup);
  if (holder){ res.outcome = OUTCOME.OWNED; res.detail = holder; return res; }
  if ((league.claimOK || {})[row.pickup] === false){ res.outcome = OUTCOME.NOT_CLAIMABLE; return res; }
  var pick = pickDrop(league, key, row, {});
  if (!pick.drop){
    var onlyPool = pick.why.length
      && pick.why.every(function(w){ return /not the same kind of team/.test(w); });
    res.outcome = onlyPool ? OUTCOME.WRONG_POOL : OUTCOME.NO_DROP;
    res.detail = pick.why.join('; ');
    return res;
  }
  res.drop = pick.drop; res.outcome = OUTCOME.WON_ALONE;
  return res;
}
/* Applying a claim is separate from deciding it, so the caller can show the answer before it
   commits — and so the suite can check the decision without a roster to write into. */
function applyClaim(league, div, seat, res){
  if (!GOT[res.outcome]) return false;
  var key = seatKey(div, seat), roster = league.rosters[key];
  var at = roster.indexOf(res.drop);
  if (at !== -1) roster.splice(at, 1);
  roster.push(res.pickup);
  return true;
}
/* A first-come claim produces the SAME transaction row as a coin flip, so the tab that lists
   them does not have to know which kind it was looking at. */
function claimRow(div, seat, res, opts){
  opts = opts || {};
  return {div: div, week: opts.week == null ? null : opts.week, owner: seat, row: null,
          'in': res.pickup, out: res.drop, how: 'first come', contested: false,
          fee: opts.fee == null ? null : Number(opts.fee),
          window: opts.window || null, effective: opts.effective || null};
}

/* ================= THE DRAFT ==============================================================
 * ONE STORE FOR THE DRAFT RULE, read by the board and by the back end.
 *
 * Casey, 1 Nov 2026: "there's three divisions. I think what we would do is have three owners
 * draft on behalf of the division." Three people typing means the league has to be able to
 * refuse a pick, and the league refusing on a different rule from the one the board showed is
 * the worst outcome of all -- the typist is told yes and finds out later. So the rule lives
 * here, the board's `legalFor` calls it, and the Worker's `fn=draftpick` calls it.
 *
 * ELEVEN ROUNDS, EXACTLY THREE NFL AND EIGHT COLLEGE. Nine seats per division. Each division
 * drafts from the same teams INDEPENDENTLY, so a team taken in Predator is still there for
 * Viper -- which is why `picks` is one division's picks and never the league's.
 */
var DRAFT = {SEATS: 9, ROUNDS: 11, NEED: {NFL: 3, COL: 8}};
/* TWO BUCKETS, NOT THREE. A roster is 3 NFL and 8 college, and the FBS/FCS split does not
   matter to the draft rule at all. */
function draftBucket(pool) { return pool === 'NFL' ? 'NFL' : 'COL'; }

/* '' when the pick is legal, otherwise the reason IN WORDS THE TYPIST READS. A refusal that
   says "invalid" tells somebody standing at a draft table nothing they can act on. */
function draftCheck(picks, seat, team, poolOf) {
  picks = picks || [];
  if (!team) return 'no team was named';
  var n = Number(seat);
  if (!(n >= 0 && n < DRAFT.SEATS)) return 'that is not one of the ' + DRAFT.SEATS + ' seats';
  if (picks.length >= DRAFT.SEATS * DRAFT.ROUNDS)
    return 'this division has finished its draft';
  for (var i = 0; i < picks.length; i++) {
    if (picks[i] && picks[i].team === team)
      return team + ' has already been drafted in this division';
  }
  var pool = typeof poolOf === 'function' ? poolOf(team) : poolOf;
  if (!pool) return 'that team is not on this board';
  var mine = [];
  for (var j = 0; j < picks.length; j++) if (picks[j] && Number(picks[j].owner) === n) mine.push(picks[j]);
  if (mine.length >= DRAFT.ROUNDS)
    return 'that owner already has all ' + DRAFT.ROUNDS + ' of their teams';
  var want = draftBucket(pool), have = 0;
  for (var m = 0; m < mine.length; m++) {
    var mp = typeof poolOf === 'function' ? poolOf(mine[m].team) : null;
    if (mp && draftBucket(mp) === want) have++;
  }
  if (have >= DRAFT.NEED[want])
    return 'that owner already has their ' + DRAFT.NEED[want] + ' '
         + (want === 'NFL' ? 'NFL' : 'college') + ' teams';
  return '';
}

/* WHOSE PICK IT IS. The draw holds for two rounds and the second of the two runs backwards,
   which is how this league drafts. Round 11 is a block of its own. Derived from the draws, so
   the board and the back end cannot disagree about who was on the clock. */
var DRAFT_BLOCKS = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11]];
function draftBlockOf(round) {
  for (var i = 0; i < DRAFT_BLOCKS.length; i++)
    if (DRAFT_BLOCKS[i].indexOf(round) >= 0) return i;
  return -1;
}
function draftSlot(draws, overall) {
  /* -> {round, pickInRound, owner} for the 0-based pick number, or null when the draw for that
     block has not been entered yet. Nobody is on the clock until the order is drawn. */
  var round = Math.floor(overall / DRAFT.SEATS) + 1;
  if (round > DRAFT.ROUNDS) return null;
  var b = draftBlockOf(round);
  var ord = (draws || {})[b] || (draws || [])[b];
  if (!ord || ord.length !== DRAFT.SEATS) return null;
  var seq = DRAFT_BLOCKS[b].indexOf(round) === 1 ? ord.slice().reverse() : ord.slice();
  var i = overall % DRAFT.SEATS;
  return {round: round, pickInRound: i + 1, owner: seq[i], overall: overall + 1};
}

return {resolve: resolve, claim: claim, applyClaim: applyClaim, claimRow: claimRow,
        DRAFT: DRAFT, draftBucket: draftBucket, draftCheck: draftCheck,
        draftSlot: draftSlot, draftBlockOf: draftBlockOf, DRAFT_BLOCKS: DRAFT_BLOCKS,
        seatKey: seatKey, heldBy: heldBy,
        OUTCOME: OUTCOME, GOT: GOT, MAX_ROWS: MAX_ROWS, MAX_DROPS: MAX_DROPS,
        condRows: condRows,
        sameSide: sameSide,
        _hash32: hash32, _mulberry32: mulberry32, _flipKey: flipKey};
}));


/* ===== board.js ===== */
/* THE FOUR LEAGUE FACTS A SETTLE NEEDS, IN ONE PLACE.
 *
 * `peloton.js` decides who gets a contested team. It is handed four things it does not work out
 * for itself: what pool each team is in, whose teams have met their hold, which teams have
 * enough games left to be claimed, and which have enough left to be traded away. Those four came
 * out of functions living inside the trades page.
 *
 * THAT WAS FINE WHILE ONLY THE PAGE COULD SETTLE A WEEK. Monday is going back to settling
 * itself, in the back end, and the back end cannot call a function that lives in a page. The
 * obvious move is to copy those four functions across. That is the mistake this project has paid
 * for more than once: two stores of one fact disagree, and here they would disagree about who
 * owns a team. So they live here, and BOTH sides call this.
 *
 * PURE, for the same reasons peloton.js is pure: no DOM, no network, no clock of its own. The
 * date is an argument. A settle that reads the clock cannot be tested on a Monday in December,
 * and cannot be proved to agree with a settle run at a different moment.
 *
 * WHAT A TEAM IS, IN HERE: {n: name, pool: 'FBS'|'FCS'|'NFL', dates: ['YYYY-MM-DD', ...]}.
 * Nothing else about a team matters to any of this -- no rating, no projection, no schedule
 * detail beyond the day each game is played.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Board = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

/* HOW FAR THROUGH ITS HOLD ONE TEAM IS, ON ONE SEAT.
 *
 * `since` is the day that seat acquired it, or '' for a team it drafted. A drafted team counts
 * every game of its season: Casey, 11 Sep 2026, "a game played on or before draft day counts,
 * because there could be games played before draft day." A traded team starts again from the
 * day it changed hands, because a hold belongs to the OWNER and not to the team.
 *
 * A GAME PLAYED TODAY HAS NOT COUNTED YET. `d < today` is deliberate: the hold is met the day
 * AFTER the third game, which is the same line the Pickups tab draws.
 */
function holdOf(dates, since, today, need) {
  var done = 0, future = [];
  for (var i = 0; i < (dates || []).length; i++) {
    var d = dates[i];
    if (d >= since && d < today) done++;
    else if (d >= today) future.push(d);
  }
  var short = need - done;
  return {
    done: done, need: need, met: short <= 0,
    /* THE DAY THE HOLD FINISHES, or null when the schedule runs out first. A team can reach the
       end of its season still inside its hold. UNKNOWN IS NOT ZERO AND NEITHER IS IMPOSSIBLE:
       `stuck` is which of the two this is, so a caller never has to guess from a null. */
    on: short <= 0 ? null : (future.length >= short ? future[short - 1] : null),
    stuck: short > 0 && future.length < short
  };
}

/* HOW MANY GAMES A TEAM HAS LEFT, counting one played today as still to come. */
function leftOf(dates, today) {
  var n = 0;
  for (var i = 0; i < (dates || []).length; i++) if (dates[i] >= today) n++;
  return n;
}

/* EVERYTHING peloton.js ASKS FOR, BUILT ONCE.
 *
 *   teams       [{n, pool, dates}]
 *   rosters     {'DIV|Seat': [team name, ...]}
 *   acquiredAt  {'DIV|Seat': {team name: 'YYYY-MM-DD'}}
 *   today       'YYYY-MM-DD'
 *   claimFrom   'YYYY-MM-DD'   the day a claim made now would start scoring
 *   divisions   ['PFD','VFD','SFD']
 *   rules       {hold_games, claim_min, trade_away_min}
 *
 * TWO THRESHOLDS, NOT ONE, and they are different rules. A team coming IN needs `claim_min`
 * games left. A team going OUT needs `trade_away_min`, which is one. So a team can be long past
 * its hold and still be stuck on a roster, and calling that "inside its hold" would hand the
 * owner a reason that is not the reason.
 *
 * AND THEY ARE COUNTED FROM TWO DIFFERENT DATES, which is the other half of the same point.
 * Casey, 31 Oct 2026: "North Dakota only has two games remaining after today, and they're still
 * available to be picked up today. And so since we're past this week's trade window, they
 * shouldn't be available because there's only two games left."
 * HE IS RIGHT. The hold runs from TODAY, because a game played today is being served right now.
 * A CLAIM cannot run from today: it takes effect the day after its window closes, so every game
 * before `claimFrom` is one the new owner can never play. North Dakota played on 31 Oct and had
 * 7 and 21 Nov left; counted from today that is three games and counted from the 4 Nov effective
 * date it is two, and two is the honest answer to "can I claim this team".
 * `claimFrom` falls back to `today`, which is what every caller used to pass, so a caller that
 * has not been taught the difference behaves exactly as it did.
 */
function build(o) {
  var teams = o.teams || [], rules = o.rules || {};
  var need = rules.hold_games || 3;
  var claimMin = rules.claim_min || 3;
  var awayMin = rules.trade_away_min == null ? 1 : rules.trade_away_min;
  var today = o.today;
  var claimFrom = o.claimFrom || today;
  var byName = {}, pools = {}, claimOK = {}, tradeAwayOK = {}, claimLeft = {};
  for (var i = 0; i < teams.length; i++) {
    var t = teams[i];
    byName[t.n] = t;
    pools[t.n] = t.pool;
    var left = leftOf(t.dates, today);
    var leftIn = leftOf(t.dates, claimFrom);
    claimLeft[t.n] = leftIn;
    claimOK[t.n] = leftIn >= claimMin;
    tradeAwayOK[t.n] = left >= awayMin;
  }
  /* ---- A TEAM RETURNED TO THE POOL IS UNAVAILABLE FOR ONE WEEK -------------------------
   * The commissioner's written rule: "Any team returned to the pool will be considered inactive
   * for one week." THE UNIT IS A TRADE WINDOW, NOT A COUNT OF DAYS.
   *
   * Casey, 3 Nov 2026, relaying Bob: "when a team is dropped, they don't have to actually play a
   * game to be picked back up. They just have to be 1 week has to pass so that the rest of the
   * owners have a chance to see that they're available before they can be picked up again."
   *
   * Casey, 3 Nov 2026, correcting the first reading of that: "It's not 7 calendar days that a
   * team is unavailable. Basically, just one trade cycle has to pass. So I guess 7 days would
   * fall within that. But essentially, once the trade window opens and closes for 1 week after
   * they're dropped, then they'd be available per pickup the next week."
   *
   * SO IT IS A CYCLE AND NOT A CLOCK. A team dropped in one settle is claimable in the next one.
   * The freeze exists so the other twenty-six owners get a chance to notice the team is free,
   * and the thing they get the chance in is a window. A bye does not extend it and a Saturday
   * does not end it.
   *
   * THE ARITHMETIC IS A WINDOW COUNT, EVEN THOUGH IT ADDS DAYS. Both dates here are window
   * dates: `on` is the Wednesday a drop took effect and `claimFrom` is the Wednesday a claim
   * made now takes effect, and `weekCloses` puts every window exactly seven days from the last.
   * So adding seven days per window lands on that window, and the 7 is the length of a league
   * week that this file already uses everywhere. It is not a calendar count from an arbitrary
   * day, which is what the first version was.
   *
   * THE DATE IS `claimFrom`, NOT `today`, for the same reason `claimOK` uses it: the question is
   * whether the window will have passed by the day a claim made now starts scoring.
   *
   * THIS REPLACED A GAME-BASED READING, built and shipped on 2 Nov 2026 from an inference about
   * what "a week" meant, which refused a pickup the league had intended to allow -- Houston went
   * to Steve Eriksson in the week 8 settle and the game rule would have taken it back. A rule
   * read out of the commissioner's wording is a rule to ASK about, not to build.
   */
  var dropped = o.droppedAt || {};
  var freezeWins = (rules.drop_freeze_windows == null) ? 1 : Number(rules.drop_freeze_windows);
  var claimFrozen = {}, frozenUntil = {}, frozenSince = {};
  for (var fi = 0; fi < teams.length; fi++) {
    var ft = teams[fi];
    claimFrozen[ft.n] = false;
    /* THE LAST DROP THAT HAD ALREADY HAPPENED. A drop dated AFTER the day the claim takes effect
       has not happened yet, so on that day the team was still on somebody's roster and was never
       returned to the pool. Reading the newest drop whatever its date froze a team in September
       on the strength of an October trade -- test_sandbox_ui.js caught it by winding the clock
       back while the log kept the whole season. */
    var hist = dropped[ft.n] || [];
    var on = null;
    for (var fh = 0; fh < hist.length; fh++) if (hist[fh] <= claimFrom) on = hist[fh];
    if (!on) continue;
    var free = dayPlus(on, 7 * freezeWins);
    if (claimFrom >= free) continue;     // the window has passed, so it is free
    claimFrozen[ft.n] = true;
    frozenUntil[ft.n] = free;
    frozenSince[ft.n] = on;
  }

  var rosters = o.rosters || {}, got = o.acquiredAt || {};
  var holdMet = {};
  Object.keys(rosters).forEach(function (k) {
    holdMet[k] = {};
    (rosters[k] || []).forEach(function (n) {
      var since = ((got[k] || {})[n]) || '';
      var t = byName[n];
      /* A TEAM THE BOARD HAS NEVER HEARD OF CANNOT BE SAID TO HAVE MET ITS HOLD. Saying true
         would let it be dropped on the strength of a name nobody can check. */
      holdMet[k][n] = t ? holdOf(t.dates, since, today, need).met : false;
    });
  });
  return {divisions: o.divisions, rosters: rosters, pools: pools,
          holdMet: holdMet, claimOK: claimOK, tradeAwayOK: tradeAwayOK,
          /* HOW MANY, so a refusal can say the number rather than only the word. */
          claimLeft: claimLeft, claimFrom: claimFrom, claimMin: claimMin,
          /* THE REFUSAL NAMES THE TWO DATES IT IS COUNTING FROM. "Dropped recently" explains
             nothing; "dropped on 28 Oct, claimable after its game on 7 Nov" is checkable. */
          claimFrozen: claimFrozen, frozenUntil: frozenUntil, frozenSince: frozenSince};
}

/* WHICH ENTRIES A SETTLE ACTUALLY TAKES, AND THE SHAPE THE RESOLVER WANTS THEM IN.
 *
 * This lived in the trades page. It is here because the back end settles Monday too, and the
 * first version of the back end got it wrong in two ways at once: it handed the resolver a map
 * keyed by seat when the resolver wants a LIST, and it skipped both filters below. The suite
 * caught it. That is the whole argument for this file existing.
 *
 * THREE THINGS ARE FILTERED OUT, and each is a different situation:
 *   a row for a DIFFERENT WEEK  -- last week's entry is spent, not pending
 *   a list never SENT           -- a draft somebody typed and left is not an entry
 *   a row with no pickup        -- an empty line in the middle of a list
 */
function pending(requests, week) {
  var out = [];
  Object.keys(requests || {}).forEach(function (k) {
    var r = requests[k];
    if (!r || r.week !== week || !(r.rows || []).length) return;
    if (!r.submitted) return;
    var b = k.split('|');
    /* THE WEEK AND THE SENT STAMP TRAVEL WITH THE ROW. This rebuilt a bare {seat, div, rows} and
       dropped both, so `settleWeek` recorded `week: undefined, submitted: null` for every seat and
       the What Was Waiting card printed "never sent" against lists this very function had just
       refused to include unless they WERE sent. Casey, 10 Nov 2026: "saying never sent makes me
       and Bob look at it and think that, oh, this trade was submitted but never sent. But it was
       sent, because those are the trades that got actually processed."
       ANY FACT THE WRITER KNEW AND THE READER CANNOT RECOVER BELONGS IN THE OBJECT. */
    out.push({seat: b[1], div: b[0], week: r.week,
              submitted: r.submitted || null,
              rows: r.rows.filter(function (x) { return x && x.pickup; })});
  });
  return out.filter(function (r) { return r.rows.length; });
}

/* ---- THE DAY WEEK N's LISTS CLOSE, AND THE DAY WHAT THEY WON STARTS SCORING ---------------
 * A league week runs Tuesday to Monday. Week N's lists close on the Monday that ENDS week N, and
 * a trade takes effect the day AFTER its window closes -- Casey's own wording on the Trades tab:
 * "a trade takes effect the day after its window closes, so a game played on the Tuesday still
 * belongs to the old owner." The window runs Monday to Tuesday, so effective is the Wednesday.
 * BOTH DERIVED, NEVER TYPED, AND BOTH HERE because the page and the back end each need them and
 * a second copy of either is a second answer to the same question. The worker had `weekCloses`
 * of its own and the page had neither. */
/* N DAYS AFTER A DATE, as a date. The only arithmetic here that is not a week boundary, and it
   lives in this file so the page and the back end add days the same way. UTC throughout, like
   weekCloses: a date plus seven days has no timezone in it. */
function dayPlus(day, n) {
  return new Date(Date.parse(String(day).slice(0, 10) + 'T00:00:00Z') + n * 86400000)
    .toISOString().slice(0, 10);
}

function weekCloses(week, week1) {
  var w1 = Date.parse((week1 || '2026-09-08') + 'T00:00:00Z');
  return new Date(w1 + ((Number(week) - 1) * 7 + 6) * 86400000).toISOString().slice(0, 10);
}
function effectiveOf(week, week1) {
  return new Date(Date.parse(weekCloses(week, week1) + 'T00:00:00Z') + 2 * 86400000)
    .toISOString().slice(0, 10);
}

/* ---- EVERY DAY EACH TEAM WAS RETURNED TO THE POOL -----------------------------------------
 * -> {team: ['YYYY-MM-DD', ...]} ascending, one entry per time it left a roster.
 *
 * A LIST AND NOT THE LATEST ONE. Which drop matters depends on the day being asked about, and
 * that day is not known here -- `build` knows it. Returning only the newest date meant a drop
 * that has not happened yet hid an earlier one that had, so the caller could not ask "had this
 * team been returned to the pool by then" for any day but today. A team can be dropped, picked
 * back up and dropped again; all of it is kept and `build` chooses.
 *
 * THE LOG DOES NOT ALWAYS CARRY THE DATE. A row settled by a Monday coin flip stores
 * `effective: null`, because the window object it came from had no date on it; only a first come
 * claim stamps one. So the date is DERIVED from the row's week when it is missing, through the
 * same `effectiveOf` every other date here comes from. Reading `effective` alone left every
 * coin-flip drop undated, which is most of them.
 */
function droppedOn(log, week1) {
  var out = {};
  var rows = log || [];
  for (var i = 0; i < rows.length; i++) {
    var e = rows[i];
    var team = e && e.out;
    if (!team) continue;
    var d = e.effective ? String(e.effective).slice(0, 10)
          : (e.week != null ? effectiveOf(e.week, week1) : null);
    if (!d) continue;
    if (!out[team]) out[team] = [];
    if (out[team].indexOf(d) === -1) out[team].push(d);
  }
  Object.keys(out).forEach(function (k) { out[k].sort(); });
  return out;
}

/* ---- WHICH WEEK'S WINDOW A TRADE ENTERED ON THIS DAY BELONGS TO ---------------------------
 * A league week runs Tuesday to Monday, so Tuesday starts a NEW week -- but the trade window
 * runs Monday to Tuesday, which means a trade entered on the Tuesday is in the window that is
 * closing, not the one that opens the following Monday. Without the correction a Tuesday claim
 * is tested against an effective date a week late and refused for games it would really get.
 * The back end has always had this; the page did not, which is the whole reason it lives here. */
function claimWeekOf(day, week1) {
  var n = weekOf(day, week1);
  var dow = new Date(Date.parse(String(day).slice(0, 10) + 'T00:00:00Z')).getUTCDay();
  return dow === 2 ? n - 1 : n;
}

/* WHICH LEAGUE WEEK A DAY FALLS IN. One implementation, because a settle that disagrees with the
   page about the week number settles the wrong set of entries. */
function weekOf(day, week1) {
  var w1 = Date.parse((week1 || '2026-09-08') + 'T00:00:00Z');
  var n = Math.floor((Date.parse(String(day).slice(0, 10) + 'T00:00:00Z') - w1) / 604800000) + 1;
  return n < 0 ? 0 : n;
}

return {holdOf: holdOf, leftOf: leftOf, build: build, pending: pending, weekOf: weekOf,
        weekCloses: weekCloses, effectiveOf: effectiveOf, claimWeekOf: claimWeekOf,
        droppedOn: droppedOn, dayPlus: dayPlus};
}));


/* ===== worker.js ===== */
/**
 * THE REALITY FOOTBALL LEAGUE BACK END.
 *
 * WHAT THIS REPLACES AND WHY. Until 13 Sep 2026 this job was done by a Google Sheet and an Apps
 * Script bound to it. Google disabled the account that owned them, with no warning and no way
 * back except an appeal: a Gmail account a few days old, signed in from several devices,
 * publishing a web app open to anyone and sending automated mail, is the exact profile their
 * new-account abuse system fires on. Casey, 13 Sep 2026, after reading the ban notice: "I think
 * we need to move forward with another option today."
 *
 * SO THE STORE MOVED SOMEWHERE THIS BELONGS. A Cloudflare Worker with a KV namespace behind it
 * is the same shape as the script was -- one address, one doorman, a small amount of state --
 * without being a document living in somebody's personal Drive.
 *
 * IT IS NAMED FOR THE LEAGUE, NOT FOR TRADES. Casey, 13 Sep 2026: "this also grants access to
 * the entire dashboard and what their teams are ... it is really RFL overall." Identity, what
 * each owner is allowed to see, their roster, and trades are all one thing here.
 *
 * THE CONTRACT IS THE SAME ONE THE PAGE ALREADY SPEAKS, so the trades application did not have
 * to be rewritten: ping, public, redeem, me, view, submit, load, save. Three are new, and they
 * exist because email is gone: `codes` hands the commissioner each owner's sign-in code, `retire`
 * issues a fresh one, and `setup` seeds the seats the first time.
 *
 * NO EMAIL, ON PURPOSE. Casey, 13 Sep 2026: "could we just direct them to a page on the dashboard
 * that shows the results and they just have to go into the dashboard to see it?" Yes, and it
 * removes the part that got the last account killed. The commissioner hands each owner their
 * code once, and what happened on Monday is read on the dashboard. Sending to 27 strangers needs
 * a domain this league does not have yet, and a code delivered by the commissioner is the same
 * secret an email would have carried.
 *
 * EVERY WRITE NAMES THE VERSION IT IS REPLACING. Two commissioners working at once is a real
 * case -- Casey and Bob, on a Monday afternoon -- and the loser of the race must be told rather
 * than silently overwritten. That is `rev`, and it works exactly as it did on the sheet.
 */

const KEY_LEN = 40;
const CODE_LEN = 6;
/* NO I, O, 0 OR 1. These codes are read off a screen and typed on a phone by 27 people, some of
   whom are reading them out over the phone to somebody else. */
const CODE_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/* ---------- the small amount of plumbing ------------------------------------------------- */

/* TEXT/PLAIN ON PURPOSE. Any other content type makes the browser ask permission first with a
   preflight request, and that is one more thing to get wrong. Inherited from the Apps Script
   version, where it was the difference between working and not. */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function out(obj) {
  return new Response(JSON.stringify(obj), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });
}

function rand(n, abc) {
  const pool = abc || 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  let s = '';
  for (let i = 0; i < n; i++) s += pool[b[i] % pool.length];
  return s;
}

/* A TYPED CODE IS READ FORGIVINGLY. Somebody will type it in lower case, or paste it with a
   space in the middle, and refusing that teaches them nothing. */
function tidyCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function getJSON(env, k, dflt) {
  const v = await env.RFL.get(k, 'json');
  return v == null ? dflt : v;
}
const putJSON = (env, k, v) => env.RFL.put(k, JSON.stringify(v));

/* ---------- who is asking ---------------------------------------------------------------- */

/* A SEAT HOLDS PEOPLE, AND THE ROLE BELONGS TO THE PERSON.
 *
 * Casey, 13 Sep 2026: "it's important because I share that seat with Dominic. Will we have the
 * same code and then he's inherently a commissioner? We wouldn't want that to be the case."
 * He was right, and the first version had this wrong. One code per SEAT meant Casey's
 * commissioner powers came with the seat, so his co-owner would have had them too.
 *
 * So a seat has MEMBERS. Each one has their own code and their own role. Casey and Dominic
 * share the Palma/Wiedeman roster, see the same teams, and can both enter that seat's trades.
 * Only Casey's code opens the commissioner half. Several seats here are two people, so this is
 * the normal case and not a special one.
 *
 * A PERSON IS IDENTIFIED BY AN EMAIL ADDRESS, NOT A NAME. Casey, 14 Sep 2026: "I don't
 * necessarily know the names of all each and every owner", and he does hold every address. A
 * name he would have to invent is a name that will be wrong; the address is the thing he
 * actually has.
 *
 * BUT THE ID IS NOT THE ADDRESS. Every member carries a short `id` that never changes. The
 * address is an attribute hanging off it. Correcting somebody's address must not sign them out
 * of every device they own, and it would if the address were the identity.
 *
 * THE ADDRESSES ARE THE ONE PRIVATE THING IN HERE. `view`, which every owner calls, returns no
 * address and no member list at all -- only how many devices a seat has signed in. Only the
 * commissioner half ever sees who is on a seat.
 */
function membersOf(seat) {
  /* A SEAT WRITTEN BEFORE MEMBERS EXISTED READS AS ONE MEMBER. Nobody is signed out by the
     upgrade and no code changes. */
  if (seat.members && seat.members.length) return seat.members;
  return [{ id: 'm1', email: seat.email || '', label: '', code: seat.code,
            role: seat.role || 'owner', retiredSeq: seat.retiredSeq || 0 }];
}

/* HOW A PERSON IS NAMED BACK TO A HUMAN READER, on the Access List and nowhere else. */
const memberLabel = (m) => m.label || m.email || m.id;

/* NEWEST FIRST, CAPPED, AND WRITTEN IN THE SAME BREATH AS THE CHANGE ITSELF. Two stores of one
   fact are written together or one of them lies -- so a change that fails to save never gets a
   history line, because the line is written after the access list it describes. */
const LOG_MAX = 200;
async function noteAccess(env, div, seat, what, by) {
  const log = await getJSON(env, 'accesslog', []);
  log.unshift({ at: new Date().toISOString(), div, seat, what, by: by || '' });
  await putJSON(env, 'accesslog', log.slice(0, LOG_MAX));
}

async function whois(env, given) {
  const key = String(given || '').trim();
  if (!key) return null;
  const keys = await getJSON(env, 'keys', {});
  const row = keys[key];
  if (!row) return null;
  const access = await getJSON(env, 'access', []);
  const seat = access.find((a) => a.div === row.div && a.seat === row.seat);
  if (!seat) return { dead: 'that seat is no longer on the access list' };
  if (seat.status === 'inactive' || seat.status === 'removed') {
    return { dead: 'that seat has been made inactive' };
  }
  const me = membersOf(seat).find((m) => m.id === row.member);
  if (!me) return { dead: 'that person is no longer on that seat' };
  /* A KEY ISSUED BEFORE THAT PERSON WAS LAST RETIRED IS DEAD. Counted per person, so retiring
     one co-owner does not sign the other out of the same seat. */
  if ((me.retiredSeq || 0) > (row.seq || 0)) {
    return { dead: 'the sign-ins for that person were retired' };
  }
  return { key, div: row.div, seat: row.seat, member: me.id,
           role: me.role || 'owner', email: me.email || '',
           /* WHICH DIVISION'S DRAFT THIS PERSON MAY TYPE, or '' for none. It is read here, on
              every single request, which is what makes a grant given during the draft take
              effect on that person's next pick with nobody signing in again. */
           drafts: String(me.drafts || '') };
}

/* ---------- who may type a division's draft ----------------------------------------------
 *
 * Casey, 2 Nov 2026, choosing between a plain "can draft" box and a named division: one named
 * division each. So a Viper typist cannot put a pick into Predator even by accident.
 *
 * A COMMISSIONER MAY TYPE FOR ANY DIVISION. Casey and Bob are the two people who will be fixing
 * things on the night, and a permission that can lock them out is worse than no permission.
 */
const DRAFT_DIVS_ALL = ['PFD', 'VFD', 'SFD'];
/* ---- A THIRD KIND OF DRAFTER: AN OWNER WHO MAKES THEIR OWN PICKS AND NOBODY ELSE'S --------
 * Casey, 10 Dec 2026: "we may have some people remote that are not at the location where we're
 * drafting ... We should have the ability to give people the ability to either, just view the
 * draft, or they can draft for themselves and only get to press the draft button at their pick."
 * Stored as `drafts: 'OWN'` and answered as 'own'. Their division is the seat's own division.
 * The person in the room keeps the division and can still make a remote owner's pick for them.
 * THE LEAGUE IS WHAT ENFORCES IT: `draftpick` refuses an 'own' drafter's pick unless their own
 * seat is on the clock, and every other draft write refuses them outright. */
const DRAFT_OWN = 'OWN';
function draftsFor(who) {
  if (!who || who.dead) return '';
  if (isCommish(who)) return 'any';
  const g = String(who.drafts || '');
  if (g === DRAFT_OWN) return 'own';
  return DRAFT_DIVS_ALL.indexOf(g) >= 0 ? g : '';
}
const mayDraft = (who, div) => {
  const g = draftsFor(who);
  if (g === 'own') return !!who && who.div === div;
  return g === 'any' || (!!g && g === div);
};
/* WHAT AN 'own' DRAFTER IS TOLD WHEN THEY TRY ANYTHING BUT THEIR OWN PICK. */
const OWN_ONLY_NOTE = 'you make your own picks and nothing else. Ask the person drafting for '
                    + 'your division. Nothing was written.';

/* WHERE ONE PERSON'S OWN SETTINGS LIVE. Built from the sign-in and nothing else. */
const prefsKey = (who) => 'prefs|' + who.div + '|' + who.seat + '|' + who.member;

const isCommish = (who) => !!(who && !who.dead && who.role === 'commissioner');
/* AT LEAST ONE COMMISSIONER MUST SURVIVE ANY CHANGE, anywhere in the league, on any seat. */
const anyCommish = (access) =>
  access.some((a) => a.status !== 'inactive' && membersOf(a).some((m) => m.role === 'commissioner'));

/* ---------- the state, and the safe write ------------------------------------------------ */

async function readState(env) {
  const box = await getJSON(env, 'state', { rev: 0, state: null });
  return box;
}

async function writeState(env, state, rev) {
  await putJSON(env, 'state', { rev, state, at: new Date().toISOString() });
}

/* WHAT EVERY OWNER MAY SEE, BUILT SMALLER RATHER THAN HIDDEN.
 * A field that is merely hidden is still in the answer for anyone who looks, which is the same
 * mistake the league dashboard's own filter exists to avoid. So this constructs what is public
 * instead of removing what is not.
 */
function publicOf(box) {
  const s = (box && box.state) || {};
  const tx = [];
  for (const t of s.log || []) {
    if (!t || t['in'] == null) continue;
    tx.push({
      week: t.week == null ? null : t.week,
      div: t.div || '', owner: t.owner || '',
      in: t['in'], out: t.out || '', how: t.how || '',
      contested: !!t.contested, effective: t.effective || null,
      fee: typeof t.fee === 'number' ? t.fee : null,
      fee_note: t.fee_note || '',
      /* WHEN IT WAS ACTUALLY PROCESSED. Casey, 5 Oct 2026: "I think we need somewhere a
         timestamp that shows what time the trades were processed, in Arizona time." The settle
         has always stamped every row it writes, and this filter dropped the field, so no page
         could show it however it was asked. It is a real instant in UTC; every page turns it
         into Arizona for the reader. */
      at: t.when || null,
    });
  }
  return { ok: true, rev: box.rev, at: new Date().toISOString(),
           transactions: tx, rosters: s.rosters || null };
}

/* ---------- the handlers ------------------------------------------------------------------ */

async function handle(request, env) {
  const url = new URL(request.url);
  let body = {};
  if (request.method === 'POST') {
    try { body = JSON.parse(await request.text()) || {}; } catch (e) { body = {}; }
  }
  const p = (n) => body[n] != null ? body[n] : url.searchParams.get(n);
  const fn = p('fn') || 'load';
  const given = p('key') || '';

  /* OPEN TO ANYBODY, ON PURPOSE. `ping` says the back end is alive. `public` is what the two
     dashboards read and carries nothing private. `redeem` is how a person gets a key in the
     first place, so it cannot need one. */
  if (fn === 'ping') {
    const access = await getJSON(env, 'access', []);
    const box = await readState(env);
    /* WHETHER THE SETUP WORD IS CONFIGURED, AND NEVER WHAT IT IS.
       Cloudflare does not list secrets on the bindings diagram, so the only way to tell from
       outside was to try using it -- and a wrong word and a missing one give the same answer, on
       purpose. A yes-or-no says what is needed and gives away nothing: knowing that a password
       exists has never helped anybody guess it. */
    /* THE CRON LINE IS WHAT wrangler.jsonc ASKS FOR, NOT WHAT CLOUDFLARE IS RUNNING, and saying
       so is the point. This field read "0 23 * * 1 (Mon 4:00pm AZ)" on the Sunday the back end
       settled week 4, which is how a wrong schedule stayed invisible: the thing that fires and
       the thing that describes it were two different stores of one fact. `settle_now` is the
       guard's own answer at this moment, which is a fact about the code that is running. */
    const now = scheduleOK();
    return out({ ok: true, at: new Date().toISOString(), seats: access.length,
                 ready: !!box.state, rev: box.rev, store: 'cloudflare',
                 admin_set: !!env.ADMIN,
                 /* ---- WHICH BUILD IS ACTUALLY RUNNING ------------------------------------
                  * Casey pushed the drop-freeze fix at 3:22pm AZ on 2 Nov 2026 and the 4:00pm
                  * settle granted a team the fix refuses. The rule was in the page and not in
                  * the Worker, because the bundle had been built and never committed -- and
                  * NOTHING THE WORKER SERVED SAID WHICH CODE IT WAS RUNNING, so neither of us
                  * could tell before the deadline. `cron_asked_for` already carries that lesson
                  * about the schedule; this is the same lesson about the code.
                  * The stamp is injected by build_worker.py from the md5 of the three sources,
                  * so it changes if and only if the deployed code changes. */
                 build: (typeof WORKER_BUILD === 'undefined' ? null : WORKER_BUILD),
                 cron_asked_for: '0 23 * * MON (Mon 4:00pm AZ)',
                 az_now: now.az, settle_now: now.ok,
                 settle_rule: 'Monday, 4:00pm AZ or later',
                 last_skip: await getJSON(env, 'lastScheduleSkip', null) });
  }

  if (fn === 'public') return out(publicOf(await readState(env)));

  /* SEEDING THE SEATS. Done once, by somebody holding the setup word that lives in this Worker's
     own settings and nowhere else. It creates the 27 access records and a code for each. */
  if (fn === 'setup') {
    if (!env.ADMIN || String(p('admin') || '') !== env.ADMIN) {
      return out({ ok: false, why: 'admin', note: 'that is not the setup word' });
    }
    const seats = p('seats') || [];
    if (!seats.length) return out({ ok: false, why: 'empty', note: 'no seats were sent' });
    const existing = await getJSON(env, 'access', []);
    const byKey = {};
    for (const a of existing) byKey[a.div + '|' + a.seat] = a;
    const access = seats.map((s) => {
      const had = byKey[s.div + '|' + s.owner];
      /* AN EXISTING SEAT KEEPS ITS PEOPLE, THEIR CODES AND THEIR ROLES. Re-running setup must
         never sign the league out or quietly demote a commissioner. */
      if (had) return { ...had, members: membersOf(had) };
      /* A SEAT SEEDED WITH NO ADDRESSES STILL GETS ONE MEMBER AND ONE CODE. The addresses can
         be filled in later without anybody signing in again, because the id is what the key
         points at. */
      const people = (s.members && s.members.length) ? s.members : [{ email: '' }];
      return { div: s.div, seat: s.owner, status: 'active',
               members: people.map((x, i) => ({ id: 'm' + (i + 1),
                 email: String((x && x.email) || ''), label: String((x && x.label) || ''),
                 code: rand(CODE_LEN, CODE_ABC), role: 'owner', retiredSeq: 0 })) };
    });
    /* THE FIRST COMMISSIONERS. Without one, the Access List -- the only place a role can be
       changed -- belongs to nobody, which is a locked room with the key inside it.
       Naming a person is optional; without one the seat's first member gets it. */
    const firsts = p('commissioners') || (p('commissioner') ? [p('commissioner')] : []);
    for (const f of firsts) {
      const seat = access.find((a) => a.div === f.div && a.seat === f.owner);
      if (!seat) continue;
      const want = f.member || f.email;
      const m = want ? seat.members.find((x) => x.id === want || (x.email && x.email === want))
                     : seat.members[0];
      if (m) m.role = 'commissioner';
    }
    await putJSON(env, 'access', access);
    return out({ ok: true, seats: access.length,
                 codes: access.flatMap((a) => a.members.map((m) => ({ div: a.div, seat: a.seat,
                        member: m.id, who: memberLabel(m), code: m.code, role: m.role }))) });
  }

  /* SIGNING IN. The owner types the code their commissioner gave them and this device gets a key
     of its own. The code keeps working, because one person signs in on a phone AND a laptop and
     making the second one need a fresh code is a support call nobody needs. */
  if (fn === 'redeem') {
    const code = tidyCode(p('t'));
    if (code.length !== CODE_LEN) {
      return out({ ok: false, why: 'bad', note: 'a sign-in code is six letters and numbers' });
    }
    const access = await getJSON(env, 'access', []);
    let seat = null, me = null;
    for (const a of access) {
      const hit = membersOf(a).find((m) => tidyCode(m.code) === code);
      if (hit) { seat = a; me = hit; break; }
    }
    /* THE SAME ANSWER FOR A WRONG CODE AND A CODE ON A SEAT THAT IS TURNED OFF. Telling the two
       apart would let somebody work out which codes exist. */
    if (!seat || seat.status === 'inactive' || seat.status === 'removed') {
      return out({ ok: false, why: 'nocode',
                   note: 'that code is not one this league issued. Check it with the commissioner.' });
    }
    const keys = await getJSON(env, 'keys', {});
    const old = String(p('old') || '').trim();
    /* THE KEY THIS BROWSER IS REPLACING GOES AWAY. A browser holds one key, so signing in again
       on a phone that was already signed in used to leave the old one behind where nothing could
       use it, and the signed-in count went up by one every time. It is dropped only if it belongs
       to this same person, so Casey signing in cannot knock Dominic off the shared seat. */
    if (old && keys[old] && keys[old].div === seat.div && keys[old].seat === seat.seat
        && keys[old].member === me.id) {
      delete keys[old];
    }
    const key = rand(KEY_LEN);
    keys[key] = { div: seat.div, seat: seat.seat, member: me.id, seq: me.retiredSeq || 0,
                  issued: new Date().toISOString(), lastSeen: new Date().toISOString() };
    await putJSON(env, 'keys', keys);
    /* THE PAGE IS TOLD THE SEAT, BECAUSE THE SEAT IS WHAT IT SHOWS. */
    return out({ ok: true, key, div: seat.div, seat: seat.seat, role: me.role || 'owner' });
  }

  /* Everything past here needs a key. */
  const who = await whois(env, given);
  if (!who) {
    return out({ ok: false, why: 'nokey',
                 note: 'this device has not signed in. Ask the commissioner for your code.' });
  }
  if (who.dead) return out({ ok: false, why: 'dead', note: who.dead });

  /* THE DASHBOARD ASKS THIS ONE, and it is what decides whether the Draft tab is drawn. */
  if (fn === 'me') return out({ ok: true, me: { drafts: who.drafts || '',
                                                may_draft: draftsFor(who),
                                                div: who.div, seat: who.seat,
                                email: who.email, role: who.role } });

  /* ---- ONE PERSON'S OWN SETTINGS -------------------------------------------------------
   * Casey's watch list, and anything like it later. It is PER PERSON, not per seat: he asked
   * for it to follow HIM between his phone and his laptop, and a seat can hold two people who
   * would not want each other's shortlist.
   *
   * ITS OWN KEY, NOT A ROW IN A SHARED MAP. Thirty-three people writing into one document is a
   * lost update waiting for the week somebody notices their list is short. A key each cannot
   * collide at all.
   *
   * THE SEAT AND PERSON COME FROM THE SIGN-IN, never from anything the page sends, so nobody
   * can read or write somebody else's.
   */
  if (fn === 'prefs') {
    const v = await getJSON(env, prefsKey(who), {});
    return out({ ok: true, prefs: v });
  }

  if (fn === 'setprefs') {
    const v = p('prefs');
    if (v == null || typeof v !== 'object') {
      return out({ ok: false, why: 'bad', note: 'there were no settings in that' });
    }
    await putJSON(env, prefsKey(who), v);
    return out({ ok: true, at: new Date().toISOString() });
  }

  if (fn === 'view') {
    const box = await readState(env);
    const s = box.state || {};
    const access = await getJSON(env, 'access', []);
    const keys = await getJSON(env, 'keys', {});
    const counts = {};
    for (const k of Object.keys(keys)) {
      const r = keys[k];
      counts[r.div + '|' + r.seat] = (counts[r.div + '|' + r.seat] || 0) + 1;
    }
    const mine = who.div + '|' + who.seat;
    const reqs = s.requests || {};
    return out({
      ok: true, rev: box.rev, at: new Date().toISOString(),
      me: { div: who.div, seat: who.seat, email: who.email, role: who.role,
            drafts: who.drafts || '', may_draft: draftsFor(who) },
      /* THE SEATS ARE NOT SECRET -- every owner sees the standings. The ADDRESSES are, so this
         is rebuilt with only what a roster needs. */
      seats: access.map((a) => ({ div: a.div, seat: a.seat, status: a.status,
                                  signedIn: counts[a.div + '|' + a.seat] || 0 })),
      rosters: s.rosters || null,
      acquiredAt: s.acquiredAt || {},
      mine: reqs[mine] || null,
      /* THE SEAT'S OWN VERSION, SENT WHETHER OR NOT THERE IS A LIST. The page used to read this
         off `mine.seq`, so a seat with no list read as version 0 -- and after Monday's settle
         every seat has no list while the league has counted several writes. The page would then
         propose to replace version 0 and be refused. One store of the fact, served from it. */
      seq: Number((s.seatSeq || {})[mine]) || 0,
      /* HOW MANY OTHERS ARE IN, AND NOT WHO OR FOR WHAT. Knowing which team somebody else asked
         for would let an owner steer their own list. */
      othersWaiting: Math.max(0, Object.keys(reqs).length - (reqs[mine] ? 1 : 0)),
      transactions: publicOf(box).transactions,
      /* AN OWNER GETS THEIR OWN ANSWER AND NOBODY ELSE'S. The whole results object was going out
         to every reader, and a refused row names the team somebody else asked for -- exactly what
         `othersWaiting` exists to keep quiet. The settled TRANSACTIONS are public; the wish lists
         behind them are not. */
      results: (function () {
        const R = s.results;
        if (!R || !R.results) return null;
        return { week: R.week, at: R.at, results: { [mine]: R.results[mine] || [] } };
      })(),
      ranWeeks: s.ranWeeks || {},
    });
  }

  /* AN OWNER WRITES THEIR OWN ROW AND NOTHING ELSE. The whole state is never handed to an owner
     to send back, because an owner who can send the whole state back can rewrite any roster. */
  if (fn === 'submit') {
    const box = await readState(env);
    const s = box.state;
    if (!s) return out({ ok: false, why: 'empty',
                         note: 'the league has not been set up in the trades page yet' });
    const mine = who.div + '|' + who.seat;
    s.requests = s.requests || {};

    /* ---- A STALE DEVICE MUST NOT OVERWRITE A NEWER LIST -------------------------------------
     *
     * Casey, 5 Oct 2026, about Mark Secrest's pro trade: "he entered his, re-entered the trade
     * after that ... so it would have been there for today's Monday run. And he's saying that is
     * what didn't go through."
     *
     * WHAT WAS WRONG. An owner's list is held in their own browser and pushed up WHOLE, and this
     * handler took it without asking which version it was replacing. So the last device to write
     * won, silently, and nobody was told. A phone and a laptop signed into one seat are two
     * writers. Open the page on one, add a row on the other, touch anything on the first, and the
     * first one's older list lands on top of the newer one.
     *
     * AND IT WAS WORSE THAN A RACE BETWEEN TWO DEVICES. On the page, `save()` was wired to this
     * handler for every kind of change, so merely opening a panel or choosing a team in the first
     * come form sent a list -- and a browser whose local copy was empty sent a CLEAR. Any device
     * that had loaded while the league held no list for that seat would wipe the seat's real list
     * the next time it was touched. The Sunday settle emptied every list, so every device opened
     * that evening was carrying exactly that empty copy.
     *
     * THE SEAT'S OWN VERSION, NOT THE LEAGUE'S. `rev` moves every time ANY owner writes, so
     * checking it here would refuse an owner because somebody else had submitted. `seq` counts
     * writes to THIS SEAT's entry and nothing else. A page sends the seq it last saw; if the
     * league has moved on, the write is refused and the page is handed what the league holds.
     */
    /* ---- THE COUNTER IS THE SEAT'S, NOT THE ENTRY'S -----------------------------------------
     *
     * Casey, 11 Oct 2026, relaying Brian Gardiner: "he's getting this error ... your list was
     * changed somewhere else ... And this is every week now."
     *
     * He was right and this was mine. The version was read off the LIST (`cur.seq`), and the
     * list gets DELETED in two ordinary situations:
     *   - an owner presses Take My List Back, which is `clear` and deletes the entry;
     *   - Monday's settle sets `s.requests = {}` for the whole league.
     * Either one put the version back to 0 while every page that had already submitted was
     * holding 1 or more. The next submit then compared 1 against 0, decided the list had been
     * changed somewhere else, and refused it. Nothing had changed. A VERSION COUNTER THAT CAN
     * GO BACKWARDS IS NOT A VERSION COUNTER.
     * That is why it was every week: a settle resets it for all 27 seats at once, so every owner
     * with the page still open from Sunday met it on their first submit of the new week.
     *
     * `s.seatSeq` counts writes to this seat's entry and only ever climbs. It is not inside the
     * undo snapshot, so putting a week back cannot wind it back either -- an undo restores the
     * LISTS, and it is not true that the writes never happened.
     *
     * FIRST CONTACT IS NOT A REFUSAL. For a seat the counter has never seen, the baseline is the
     * highest number anybody has shown us -- the entry's own, or the one this page is holding --
     * and the write goes through. That is one forgiving write per seat, once, on the deploy that
     * introduces the counter, and strict from the second write on. The alternative is refusing
     * every owner once, which is the bug being fixed.
     */
    const cur = s.requests[mine] || null;
    s.seatSeq = s.seatSeq || {};
    const base = p('baseSeq');
    const firstEver = s.seatSeq[mine] == null;
    if (firstEver) {
      s.seatSeq[mine] = Math.max(cur ? (Number(cur.seq) || 0) : 0, Number(base) || 0);
    }
    const curSeq = Number(s.seatSeq[mine]) || 0;
    /* ---- NOTHING TO OVERWRITE IS NOTHING TO REFUSE ------------------------------------------
     *
     * Casey, 18 Oct 2026, relaying Bob Salatino: "he is trying to make a trade and he's getting
     * an error message that says somebody else on your seat sent a list a moment ago ... But no
     * one had sent a list for him." And then the detail that settles it: "there are currently no
     * trades sitting out there on the trades tab or run it tab, so nobody has submitted
     * anything."
     *
     * He is right, and this is mine again. The check compared the page's number against the
     * SEAT COUNTER, which climbs on every write and keeps climbing after the list it counted has
     * gone. So a seat with NO LIST AT ALL could still refuse a submission, on the grounds that
     * the page was behind -- behind what, though? There was nothing there. A version check
     * exists to stop one device writing over a newer list; where there is no list, there is
     * nothing it can protect, and refusing is pure loss.
     *
     * SO THE CHECK ASKS ABOUT THE LIST, NOT ABOUT THE COUNTER. It fires only when a list is
     * actually stored for this seat, and it compares against THAT LIST'S OWN version, which is
     * the thing that must not be clobbered. A list written before this counter existed carries
     * no version, and an absent version is not a mismatch -- it is nothing to compare, so the
     * write goes through.
     *
     * AND THE MESSAGE NEVER NAMES A PERSON AGAIN. "Somebody else on your seat sent a list"
     * states something this back end cannot know. It could be the owner's own phone, a
     * co-owner, or a bug of mine -- and this time it was a bug of mine, so the sentence sent Bob
     * looking for a teammate who had done nothing. A REFUSAL DESCRIBES WHAT IS STORED, NOT WHO
     * PUT IT THERE.
     */
    const curListSeq = (cur && cur.seq != null) ? Number(cur.seq) : null;
    if (cur && curListSeq != null && !firstEver && base != null
        && Number(base) !== curListSeq) {
      const n = (cur.rows || []).length;
      return out({ ok: false, why: 'stale', seq: curListSeq, mine: cur,
                   note: 'the league is already holding a newer list for your seat, with '
                       + n + ' trade' + (n === 1 ? '' : 's') + ' on it. Yours was not saved over '
                       + 'it. What you see now is the list the league has. Send yours again if '
                       + 'you still want it instead.' });
    }

    /* ---- AND A LIST THAT DISAPPEARS LEAVES A TRAIL ------------------------------------------
     * Casey, 5 Oct 2026: "I also think we need to build in something that logs what trades were
     * submitted before the Run It process takes place."
     * The settle's own results answer that for every row that was still there at 4:00pm -- each
     * one gets an outcome line, including the ones it turned down. What they cannot show is a row
     * that was REMOVED before 4:00pm, and that is precisely what happened to Mark's. So every
     * write to a list is recorded here. Newest first, capped, because this is a trail and not an
     * archive.
     *
     * THE TEAMS ARE RECORDED, AND THE FIRST VERSION WRONGLY LEFT THEM OUT.
     * I withheld them on the grounds that a record of 27 seats' intentions before Monday is the
     * one thing the peloton exists to prevent. Casey, 6 Oct 2026: "you need to put which team,
     * because otherwise the list is irrelevant for us. Bob and I need to see that as
     * commissioners. That's okay. If we don't know the team, then there's no value in showing us
     * every change to a list. And we already see what team it is in the waiting to be settled
     * section."
     * He is right and the reasoning settles it. This record is served to the COMMISSIONER HALF
     * only -- `fn=view`, which every owner calls, has never carried it and does not now -- and
     * the commissioner is already shown every team on every waiting list in the card above this
     * one. Withholding the names here protected nothing and left a log that could not answer the
     * question it exists for. A PRIVACY RULE THAT PROTECTS NOTHING IS JUST A MISSING FEATURE.
     */
    const note = (what, n, rows) => {
      s.listLog = [{ at: new Date().toISOString(), div: who.div, seat: who.seat,
                     what, n, seq: curSeq + 1,
                     /* The row shapes as they were sent, trimmed to the two fields the card
                        prints. A conditional row's rule is not kept: the question this answers is
                        "which teams were on it", and the full list is in the settle's own record. */
                     teams: (rows || []).map((r) => ({
                       in: (r && r.pickup) || '',
                       out: ((r && r.drops) || []).filter(Boolean),
                     })) }].concat(s.listLog || []).slice(0, 500);
    };

    if (p('clear')) {
      note('took the list back', cur ? (cur.rows || []).length : 0,
           cur ? (cur.rows || []) : []);
      delete s.requests[mine];
    } else {
      const rows = p('rows');
      if (!rows || !rows.length) return out({ ok: false, why: 'empty',
                                              note: 'there was nothing to send' });
      /* THE SEAT SENT IT, NOT A PERSON. Casey, 14 Sep 2026: "I don't think we'd want the
         trade recorded as the person that did the trade. It should still show the team that did
         the trade, not the individual person." Two co-owners are one owner as far as the league
         is concerned. The person who typed it is not recorded -- not shown, and not held quietly
         in the record either, because a field that exists gets displayed eventually. */
      /* THE WEEK GOES ON THE ROW. A settle only takes entries stamped with the week it is
         settling -- last week's list is spent, not pending. The first version of this stored no
         week at all, so every entry sent through here would have been skipped on Monday and the
         page would have shown a week that settled nothing. */
      s.requests[mine] = { div: who.div, seat: who.seat, rows,
                           week: p('week') == null ? null : Number(p('week')),
                           submitted: new Date().toISOString(), by: who.seat,
                           seq: curSeq + 1 };
      note('sent a list', rows.length, rows);
    }
    /* THE COUNTER MOVES ON EVERY ACCEPTED WRITE, INCLUDING A CLEAR. Taking a list back is a
       write to this seat's entry, so the version it leaves behind must be higher than the one
       before it, not absent. */
    s.seatSeq[mine] = curSeq + 1;
    const rev = box.rev + 1;
    await writeState(env, s, rev);
    return out({ ok: true, rev, seq: curSeq + 1, mine: s.requests[mine] || null });
  }

  /* ---------- FIRST COME, FIRST SERVED, DECIDED HERE --------------------------------------
   *
   * Casey, 5 Oct 2026, forwarding Mark Secrest: "I got a confirmation message that I won the
   * trade as no one else had tried to claim that team. But when I go in and look at my teams, I
   * am not seeing the change to my pro teams."
   *
   * WHAT WAS WRONG. `doClaim()` on the page ran the rules itself, wrote the new roster into that
   * browser, pushed a row onto that browser's log, and showed the owner a confirmation. Then it
   * called `save()`. For anybody who is not the commissioner that goes to `submit`, which sends
   * THE ROWS OF THEIR MONDAY LIST and nothing else. There was no route for a claim on this side
   * of the wire at all -- no handler, and nothing in the store that sent one. So every owner's
   * claim lived in their own device and died there, while telling them it had worked.
   *
   * It worked for Casey, which is why it went unseen. The commissioner's page may send the whole
   * state back through `save`, so his own claims did reach the league. He is the only person who
   * ever tested it.
   *
   * AND IT WAS NOT FIRST COME, FIRST SERVED IN ANY SENSE. Two owners could each be told they had
   * won the same team, each by their own copy, and neither claim would reach the league.
   *
   * WHAT THIS DOES. The league decides. The window, the week stamp, the roster it is judged
   * against and the record it leaves are all on this side, and the page shows this answer rather
   * than one of its own. The decision itself is `Peloton.claim`, the same function the page used
   * to call and the same one a coin flip goes through, so a claim and a settle can never disagree
   * about whether a trade was legal.
   */
  if (fn === 'claim') {
    const w = claimWindowOK();
    if (!w.ok) {
      return out({ok: true, granted: false, outcome: 'closed', closed: true, az: w.az,
                  note: `first come is open ${w.rule}. Right now it is ${w.az}.`});
    }
    const pickup = String(p('pickup') || '');
    const drops = [].concat(p('drops') || p('drop') || []).map(String).filter(Boolean);
    if (!pickup || !drops.length) {
      return out({ok: false, why: 'empty',
                  note: 'a claim needs a team to pick up and a team to drop'});
    }
    const board = await readBoard();
    if (!board) {
      return out({ok: false, why: 'noboard',
                  note: 'the board could not be read, so nothing was decided. Nothing changed.'});
    }

    /* READ, DECIDE, THEN CHECK THE LEAGUE STILL SAYS SO BEFORE ANSWERING.
     * KV has no compare and swap, so two claims landing in the same instant can both read the
     * same version and the second write wins. The window cannot be closed completely here, so
     * it is made as small as the store allows and then CHECKED: the version is re-read right
     * before the write, and the stored state is re-read right after it. An owner is told they
     * won only when the league's own copy says they hold the team. A FALSE CONFIRMATION IS THE
     * BUG THIS HANDLER EXISTS TO FIX, so an uncertain answer is reported as uncertain and never
     * rounded up to a yes.
     * The real answer is a Durable Object, which serialises properly. That is a bigger change
     * than a window that closes tomorrow afternoon allows, and it is written down in
     * START_HERE_NEXT_YEAR.md rather than left as a comment nobody reads.
     */
    for (let tries = 0; tries < 4; tries++) {
      const box = await readState(env);
      const s0 = box.state;
      if (!s0) return out({ok: false, why: 'empty', note: 'the league has not been set up yet'});
      const day = azDay();
      /* THE CLAIM IS DECIDED AGAINST THE DAY IT WOULD START SCORING, not against today. The
         effective date was already derived below to STAMP the row; it has to decide the row too,
         or a team with two games left is granted on the strength of a game the new owner can
         never play. Casey found that on 31 Oct 2026. */
      const league = Board.build({
        teams: board.teams, rosters: s0.rosters, acquiredAt: s0.acquiredAt,
        today: day, claimFrom: Board.effectiveOf(claimWeek(null, board.week1), board.week1),
        divisions: board.divisions, rules: board.rules,
        /* A FIRST COME CLAIM OBEYS THE DROP FREEZE TOO. It is the half of the week where a
           team returned to the pool is most likely to be grabbed. */
        droppedAt: Board.droppedOn(s0.log, board.week1),
      });
      const res = Peloton.claim({league, div: who.div, seat: who.seat,
                                 pickup, drops});
      if (!Peloton.GOT[res.outcome]) {
        return out({ok: true, granted: false, outcome: res.outcome, detail: res.detail || '',
                    pickup, rev: box.rev});
      }
      Peloton.applyClaim(league, who.div, who.seat, res);

      /* THE ACQUISITION DATE IS PART OF THE TRADE, NOT A DETAIL. `holdOf` reads a missing date as
         the start of the season, so a team picked up today with no date on it could be dropped
         again on the spot. The settle writes this for every row it grants and so does this. */
      const key = who.div + '|' + who.seat;
      const s1 = s0;
      s1.rosters = league.rosters;
      s1.acquiredAt = s1.acquiredAt || {};
      (s1.acquiredAt[key] = s1.acquiredAt[key] || {})[res.pickup] = day;
      const week = claimWeek(null, board.week1);
      /* ---- TWO DIFFERENT DATES, AND THEY ARE NOT INTERCHANGEABLE ----------------------------
       * `acquiredAt`, written above, is the day the owner GOT the team. The three-game hold runs
       * from there, so it is the day of the claim.
       * `effective` is the day the team starts SCORING for them, and the league's rule is the day
       * AFTER the window closes -- Casey's own wording on the Trades tab: "a trade takes effect
       * the day after its window closes, so a game played on the Tuesday still belongs to the old
       * owner." A first come claim made on the Monday is in the Monday-to-Tuesday window like any
       * other trade in it.
       * The first version stamped both from the claim day, which would have handed the new owner
       * Monday's and Tuesday's games. DERIVED FROM `weekCloses`, never typed: that returns the
       * Monday the window opens, so the Wednesday after it is two days on. */
      const effective = Board.effectiveOf(week, board.week1);
      const row = Object.assign({when: new Date().toISOString()},
        Peloton.claimRow(who.div, who.seat, res,
                         {week, fee: board.rules.trade_cost, effective}));
      s1.log = s1.log || [];
      s1.log.unshift(row);

      /* STILL THE SAME VERSION? If somebody wrote while this was deciding, the decision was made
         against a roster that has moved and must be made again. */
      const again = await readState(env);
      if (again.rev !== box.rev) continue;
      await writeState(env, s1, box.rev + 1);

      /* AND THE LEAGUE'S OWN COPY HAS TO AGREE BEFORE THE OWNER IS TOLD ANYTHING. */
      const after = await readState(env);
      const holds = (((after.state || {}).rosters || {})[key] || []).indexOf(res.pickup) !== -1;
      if (!holds) continue;
      return out({ok: true, granted: true, outcome: res.outcome, pickup: res.pickup,
                  drop: res.drop, week, rev: after.rev, effective, acquired: day});
    }
    return out({ok: false, why: 'busy',
                note: 'the league was being written to at the same moment, so nothing was '
                    + 'decided. Nothing changed. Try the claim again.'});
  }

  /* ================= THE DRAFT ============================================================
   * Casey, 2 Nov 2026: "Are you saying you can't do it with three people drafting at the same
   * time in three different divisions?"
   *
   * Three at once is the EASY case, and this is why. Each division has its own KV record, so
   * the three typists never write to the same thing and there is nothing to contend over. The
   * version check below is only ever protecting one division from ITSELF -- two devices typing
   * for Predator, which is the real risk on the night when somebody's phone dies and a second
   * person picks it up.
   *
   * THE DRAFT RECORDS ARE KEYED BY SEASON AND NOTHING IN THIS SEASON READS THEM. `draft:2027:PFD`
   * is not inside `state`, so a practice pick cannot move a 2026 roster, standing, trade or
   * slot. That is what makes it safe for Bob to play with the real board. Casey, 1 Nov 2026:
   * "I just want a tab that's there that he can look at and play with."
   *
   * THE RULE IS NOT WRITTEN HERE. `Peloton.draftCheck` is the one store and the board calls the
   * same function, so the league can never refuse a pick on a rule the board did not show.
   */
  const DRAFT_SEASON = 2027;               // the one place the season is named
  const DRAFT_DIVS = ['PFD', 'VFD', 'SFD'];
  const draftKey = (div) => 'draft:' + DRAFT_SEASON + ':' + div;
  /* ---- WHETHER THE DRAFT HAS STARTED IS ONE FACT, HELD BY THE LEAGUE ---------------------
   * Casey, 3 Nov 2026: "There needs to be a separate control somewhere else where Bob and I
   * would start the draft or stop and reset the draft and we can start over. And then ... once
   * we've started the draft, then they have the ability to set the order."
   * It used to be answered three times, by three devices, each with its own Start button on its
   * own setup card. A draft night where two divisions think it has begun and one does not is a
   * draft night nobody can referee. One key, three states, and only a commissioner moves it. */
  const PHASE_KEY = 'draft:' + DRAFT_SEASON + ':state';
  const PHASES = ['notstarted', 'running', 'done'];
  const emptyPhase = () => ({season: DRAFT_SEASON, phase: 'notstarted', at: null, by: null});
  async function readPhase(env2) {
    const r = await getJSON(env2, PHASE_KEY, null);
    return (r && PHASES.indexOf(r.phase) >= 0) ? r : emptyPhase();
  }
  const emptyDraft = (div) => ({season: DRAFT_SEASON, div: div, seq: 0, owners: [],
                                draws: {}, picks: [], typist: null, at: null, by: null});
  async function readDraft(env2, div) {
    const r = await getJSON(env2, draftKey(div), null);
    return (r && r.div === div) ? r : emptyDraft(div);
  }
  /* WHAT GOES BACK TO A PAGE. The draft itself is league-wide information -- every owner may see
     who has been taken -- so there is nothing to filter out of a board. It is built rather than
     trimmed anyway, so a field added here later cannot leak by accident. */
  const draftOut = (r) => ({div: r.div, season: r.season, seq: Number(r.seq) || 0,
                            owners: r.owners || [], draws: r.draws || {},
                            picks: r.picks || [], typist: r.typist || null,
                            at: r.at || null});

  if (fn === 'draft') {
    /* THE ANSWER SAYS WHAT THIS PERSON MAY DO, and the boards come with it only if they may do
       something. A page that is handed the boards and told separately that it may not use them
       has published the draft to somebody who is not in it. */
    const may = draftsFor(who);
    const mine = may === 'any' ? DRAFT_DIVS : may === 'own' ? [who.div] : (may ? [may] : []);
    const boards = {};
    for (const d of mine) boards[d] = draftOut(await readDraft(env, d));
    /* ---- THE NINE NAMES COME FROM THE ACCESS LIST, WHICH IS WHERE THEY ARE MANAGED --------
     * Casey, 3 Nov 2026: "all the team names should come from the access list. So Bob and I
     * manage that. They're already pre-populated. All they have to do is start with setting
     * the draft order."
     * They were, but from a list BAKED INTO THE PAGE at build time out of his league workbook.
     * That is two stores of one fact: change a seat here and the draft board would not know
     * until somebody rebuilt it. The access list is the one he and Bob keep, so it is the one
     * the draft board asks. The baked list stays as the answer when the league cannot be
     * reached, and the page says which of the two it used.
     * ONLY THE DIVISIONS THIS PERSON MAY TYPE, the same gate the boards go through. */
    const acc = await getJSON(env, 'access', []);
    const owners = {};
    for (const d of mine) {
      owners[d] = acc.filter((a) => a.div === d && a.status !== 'inactive').map((a) => a.seat);
    }
    /* THE BOARDS A WATCHER MAY SEE ARE ALL OF THEM. Casey, 3 Nov 2026: "it would just be a
       view only draft for everyone that's not actually in doing the draft ... they can see what
       that division drafter is drafting for everybody and see what's still available on the
       board, and then verbally give their pick to the drafter."
       So `boards` is what this person may TYPE and `watch` is what they may SEE, which is the
       whole league. Who has been taken is not a secret from the people in the room. */
    const watch = {};
    for (const d of DRAFT_DIVS) {
      watch[d] = mine.indexOf(d) >= 0 ? boards[d] : draftOut(await readDraft(env, d));
    }
    const ph = await readPhase(env);
    return out({ok: true, season: DRAFT_SEASON, divisions: DRAFT_DIVS,
                /* WHICH ONES THIS PERSON MAY TYPE. '' means none, which is most of the league. */
                may: may, mine: mine, boards: boards, owners: owners, watch: watch,
                phase: ph.phase, phase_at: ph.at, phase_by: ph.by,
                /* ---- THE ADDRESS GOES TO A COMMISSIONER AND TO NOBODY ELSE ---------------
                 * Casey, 3 Nov 2026, on the seat name: "it's not controlled by Palma, it's
                 * controlled by me ... shouldn't you have, like, almost use the email address
                 * that it's being controlled by?" A seat can hold two people, so its name does
                 * not answer who did a thing.
                 * `fn=draft` is called by EVERY owner, so the address is attached only when
                 * the reader is a commissioner -- the same half of this back end that already
                 * carries the access list. No owner's address ever reaches another owner. */
                phase_by_email: isCommish(who) ? String(ph.by_email || '') : '',
                commish: isCommish(who),
                /* ---- WHAT THE ACCESS LIST SAYS THIS PERSON IS DOING ON THE NIGHT -------
                 * Separate from `may`, and it has to be. `may` is the PERMISSION and it is
                 * 'any' for a commissioner, because Casey and Bob can never be locked out.
                 * `designated` is the JOB, which a commissioner picks for themselves like
                 * everybody else. Casey, 3 Nov 2026: "if I'm the drafter and the commissioner,
                 * I should be setting to both ... If I set to no draft for myself, then I
                 * can't draft. I'm just watching."
                 * The page opens somebody typing only where this names their division. */
                designated: String((who && who.drafts) || ''),
                me: {div: who.div, seat: who.seat, role: who.role},
                note: may ? '' : 'the draft has not been given to you. Ask the commissioner.',
                at: new Date().toISOString()});
  }

  /* EVERY DRAFT WRITE GOES THROUGH ONE DOOR, so the version check, the re-read and the honest
     answer cannot be written four slightly different ways. `change` is handed the record and
     returns a refusal string, or mutates it and returns ''. */
  async function draftWrite(env2, div, baseSeq, change, confirm, whenStopped) {
    if (DRAFT_DIVS.indexOf(div) < 0) {
      return out({ok: false, why: 'nodiv', note: 'that is not one of the three divisions'});
    }
    /* ---- NOTHING IS DRAFTED BEFORE THE COMMISSIONERS START IT -----------------------------
     * Casey, 3 Nov 2026: "I do see the draft has not started, start the draft button, but I'm
     * already on the draft page. And if I click draft, it's actually letting me draft. So I
     * don't understand what it's drafting to and how it knows what the draft order is, because
     * nothing's been set."
     * The phase was being REPORTED and nothing was asked to honour it, which is this project's
     * oldest mistake in a new place: a convention is not a permission. The league refuses the
     * write now, so a page that has not caught up, or an address typed in by hand, cannot
     * record a pick into a draft that has not begun or has been stopped.
     * CLAIMING THE TYPING IS THE EXCEPTION. Working out who is at the keyboard is settled
     * BEFORE the draft starts, not after. */
    if (!whenStopped) {
      const ph0 = await readPhase(env2);
      if (ph0.phase !== 'running') {
        return out({ok: false, why: 'notrunning', phase: ph0.phase,
          note: ph0.phase === 'done'
            ? 'the draft has been stopped, so nothing was written. A commissioner can open it '
              + 'again.'
            : 'the draft has not been started, so nothing was written. A commissioner starts '
              + 'it.'});
      }
    }
    /* ---- THE LEAGUE IS WHAT REFUSES, NOT THE HIDDEN TAB -----------------------------------
     * Casey, 2 Nov 2026, on granting the draft by sign-in: "then that's the only person that
     * gets to see the draft page." Hiding the tab is worth doing and is not the protection: an
     * address can be typed in by hand. So every write asks here, and asks for THIS division.
     */
    if (!mayDraft(who, div)) {
      const g = draftsFor(who);
      return out({ok: false, why: 'notyours', note: g
        ? 'you are drafting for ' + (g === 'own' ? who.div : g) + ', not ' + div
          + '. Nothing was written.'
        : 'the draft has not been given to you, so nothing was written. Ask the commissioner.'});
    }
    for (let tries = 0; tries < 4; tries++) {
      const cur = await readDraft(env2, div);
      const have = Number(cur.seq) || 0;
      /* ---- A STALE DEVICE MUST NOT OVERWRITE A NEWER BOARD -------------------------------
       * This is the lesson the owners' half of the trades page taught twice in one week. Two
       * devices typing for one division are two writers, and the last one to write would
       * otherwise win silently. A page sends the seq it last saw; if the league has moved on
       * the write is REFUSED and the page is handed what the league holds, so the typist sees
       * the real board instead of believing their own.
       * FIRST CONTACT IS NOT A REFUSAL: a page that sends no baseSeq at all is a page that has
       * not read yet, and that is a mistake worth naming rather than a write worth taking. */
      if (baseSeq == null || baseSeq === '') {
        return out({ok: false, why: 'noseq',
                    note: 'the page did not say which version it was changing, so nothing was '
                        + 'written. Nothing changed.', board: draftOut(cur)});
      }
      if (Number(baseSeq) !== have) {
        return out({ok: true, granted: false, why: 'stale',
                    note: 'this division\'s board has been changed somewhere else since this '
                        + 'page read it. Nothing was written. The board below is the league\'s.',
                    board: draftOut(cur)});
      }
      const refuse = await change(cur);
      if (refuse) {
        return out({ok: true, granted: false, why: 'refused', note: refuse,
                    board: draftOut(cur)});
      }
      cur.seq = have + 1;
      cur.at = new Date().toISOString();
      cur.by = {div: who.div, seat: who.seat};
      /* STILL THE SAME VERSION? If somebody wrote while this was deciding, decide again. */
      const again = await readDraft(env2, div);
      if ((Number(again.seq) || 0) !== have) continue;
      /* ---- A KV WRITE THAT WAS RATE LIMITED IS NOT A REFUSED PICK -----------------------
       * Cloudflare: "Workers KV has a maximum of 1 write to the same key per second. Writes
       * made to the same key within 1 second will cause rate limiting (429) errors to be
       * thrown", and the thrown message is "KV PUT failed: 429 Too Many Requests". A division's
       * whole draft is ONE key, so a draft room entering picks quickly hits that limit.
       * Casey, 8 Nov 2026: "USC is not drafted. KV put failed. 429 too many requests." The pick
       * was legal and it was wanted. The write threw, and the page was told the LEAGUE had
       * refused the pick -- so it came off the board and was lost. That is what made one owner
       * end up with ten teams and another with eight.
       * Cloudflare's own advice for this error is to retry with backoff, so that is what this
       * does. And because the documentation does NOT say whether a 429 means the write was
       * stored, the last word is a RE-READ rather than an assumption in either direction. */
      let putErr = null;
      for (let t = 0; t < 3; t++) {
        try { await putJSON(env2, draftKey(div), cur); putErr = null; break; }
        catch (e) {
          putErr = e;
          if (t < 2) await new Promise((r) => setTimeout(r, 1000 * (t + 1)));
        }
      }
      if (putErr) {
        /* IT MAY HAVE LANDED ANYWAY. Ask, rather than telling the typist something either way. */
        const landed = await readDraft(env2, div);
        if ((Number(landed.seq) || 0) === have + 1 && (!confirm || confirm(landed))) {
          return out({ok: true, granted: true, board: draftOut(landed)});
        }
        /* NOT A REFUSAL, AND IT MUST NOT READ AS ONE. `retry` tells the page to keep what it
           has and send it again, which is the same road a pick takes when the league cannot be
           reached at all. */
        return out({ok: false, why: 'retry', retry: true,
                    note: 'the league could not store that quickly enough. Nothing was written, '
                        + 'and the board still has it to send again.'});
      }
      /* AND THE LEAGUE'S OWN COPY HAS TO AGREE BEFORE THE TYPIST IS TOLD ANYTHING. KV has no
         compare and swap, so the only honest confirmation is one that has read the result back.
         A false yes is the whole bug this handler exists not to have. */
      const after = await readDraft(env2, div);
      if ((Number(after.seq) || 0) !== have + 1) continue;
      if (confirm && !confirm(after)) continue;
      return out({ok: true, granted: true, board: draftOut(after)});
    }
    return out({ok: false, why: 'busy',
                note: 'this division\'s board was being written to at the same moment, so '
                    + 'nothing was written. Nothing changed. Try it again.'});
  }

  /* ---- THE COMMISSIONERS' OWN CONTROL: START, STOP, START OVER -------------------------
   * One act, all three divisions. Only a commissioner, and the league is what refuses -- the
   * control being drawn for somebody is the convenience, never the protection.
   * `draftphase` SAYS WHAT IT DID AND READS IT BACK, like every other draft write here. KV has
   * no compare and swap, so a yes that has not re-read the result is a guess.
   */
  if (fn === 'draftphase') {
    const want = String(p('phase') || '');
    if (PHASES.indexOf(want) < 0) {
      return out({ok: false, why: 'nophase', note: 'that is not a state the draft can be in'});
    }
    if (!isCommish(who)) {
      return out({ok: false, why: 'notcommish',
                  note: 'only a commissioner can start, stop or clear the draft. Nothing was '
                      + 'changed.'});
    }
    const rec = {season: DRAFT_SEASON, phase: want, at: new Date().toISOString(),
                 by: (who && who.seat) || '',
                 /* Stored so a commissioner can be told WHICH person opened it. It is only
                    ever handed back to a commissioner; see `fn=draft`. */
                 by_email: (who && who.email) || ''};
    /* STARTING OVER CLEARS THE BOARDS, which is the whole point of it. It is the one
       destructive act here, so it is its own phase word and the page asks before sending it.
       ONE DIVISION OR ALL THREE. Casey, 3 Nov 2026: "it says clear all three. It probably
       should give that as an option or an option to clear an individual division." A division
       that has gone wrong on the night should not cost the other two their drafts. Clearing
       ONE leaves the draft running; clearing all three stops it. */
    const onlyDiv = String(p('div') || '');
    if (want === 'notstarted') {
      if (onlyDiv) {
        if (DRAFT_DIVS.indexOf(onlyDiv) < 0) {
          return out({ok: false, why: 'nodiv', note: 'that is not one of the three divisions'});
        }
        await putJSON(env, draftKey(onlyDiv), emptyDraft(onlyDiv));
        const keep = await readPhase(env);
        const b1 = {};
        for (const d of DRAFT_DIVS) b1[d] = draftOut(await readDraft(env, d));
        return out({ok: true, phase: keep.phase, phase_at: keep.at, phase_by: keep.by,
                    cleared: onlyDiv, watch: b1, boards: b1});
      }
      for (const d of DRAFT_DIVS) await putJSON(env, draftKey(d), emptyDraft(d));
    }
    /* ---- STARTING THE DRAFT SEATS WHOEVER THE ACCESS LIST NAMES ------------------------
     * Casey, 4 Nov 2026: "I had set myself as the person to be able to draft for Predator. When
     * I started the draft, it comes up with takeover drafting. It didn't set me as the drafter."
     * Who may type was a STORED fact and who IS typing was worked out from it on each page, so
     * a page that had not re-read the access list drew the wrong button. Opening the draft
     * writes the answer down instead: for each division the access list names exactly one
     * person for, that person is recorded as its typist. A division with nobody named, or with
     * two, is left for somebody to claim on the night, which is what the claim is for.
     * A DIVISION ALREADY BEING TYPED IS LEFT ALONE. */
    if (want === 'running') {
      const access = await getJSON(env, 'access', []);
      for (const d of DRAFT_DIVS) {
        const named = [];
        for (const a of access) {
          if (a.status === 'inactive' || a.status === 'removed') continue;
          for (const m of membersOf(a)) {
            if (String(m.drafts || '') === d) named.push({div: a.div, seat: a.seat});
          }
        }
        if (named.length !== 1) continue;
        const r0 = await readDraft(env, d);
        if (r0.typist && r0.typist.seat) continue;
        r0.typist = {div: named[0].div, seat: named[0].seat,
                     at: new Date().toISOString(), took_from: null};
        r0.seq = (Number(r0.seq) || 0) + 1;
        await putJSON(env, draftKey(d), r0);
      }
    }
    await putJSON(env, PHASE_KEY, rec);
    const after = await readPhase(env);
    if (after.phase !== want) {
      return out({ok: false, why: 'busy',
                  note: 'the league did not take that change, so nothing is certain. Open the '
                      + 'page again and see what it says before you do anything else.'});
    }
    const boards = {};
    for (const d of DRAFT_DIVS) boards[d] = draftOut(await readDraft(env, d));
    return out({ok: true, phase: after.phase, phase_at: after.at, phase_by: after.by,
                watch: boards, boards: boards});
  }

  if (fn === 'draftpick') {
    const div = String(p('div') || '');
    const team = String(p('team') || '');
    const board = await readBoard();
    if (!board) {
      return out({ok: false, why: 'noboard',
                  note: 'the team list could not be read, so nothing was decided. Nothing '
                      + 'changed.'});
    }
    const poolOf = (() => {
      const m = {};
      for (const t of board.teams) m[t.n] = t.pool;
      return (n) => m[n] || null;
    })();
    let seat = p('owner');
    return draftWrite(env, div, p('baseSeq'), async (rec) => {
      /* WHOSE PICK IT IS COMES FROM THE DRAW, not from the page, unless the page says plainly
         that it is typing for somebody out of turn. One store of who is on the clock. */
      const slot = Peloton.draftSlot(rec.draws, (rec.picks || []).length);
      const n = (seat == null || seat === '') ? (slot ? slot.owner : null) : Number(seat);
      if (n == null) {
        return 'the draw order for this round has not been entered yet, so nobody is on the '
             + 'clock';
      }
      /* AN OWNER WHO DRAFTS THEIR OWN PICKS MAY PICK ONLY WHEN THEIR OWN SEAT IS ON THE CLOCK,
         and never out of turn. The seat on the clock is the draw's, not the page's. */
      if (draftsFor(who) === 'own') {
        const onClock = slot ? (rec.owners || [])[slot.owner] : null;
        if (seat != null && seat !== '') return OWN_ONLY_NOTE;
        if (!onClock || onClock !== who.seat) {
          return 'it is not your pick' + (onClock ? '. ' + onClock + ' is on the clock' : '')
               + ', so nothing was written';
        }
      }
      const why = Peloton.draftCheck(rec.picks || [], n, team, poolOf);
      if (why) return why;
      rec.picks = rec.picks || [];
      rec.picks.push({team: team, owner: n,
                      round: slot ? slot.round : null,
                      pickInRound: slot ? slot.pickInRound : null,
                      overall: rec.picks.length + 1,
                      at: new Date().toISOString(),
                      by: {div: who.div, seat: who.seat}});
      return '';
    }, (after) => (after.picks || []).some((x) => x.team === team));
  }

  if (fn === 'draftundo') {
    if (draftsFor(who) === 'own') return out({ok: false, why: 'notyours', note: OWN_ONLY_NOTE});
    const div = String(p('div') || '');
    const team = p('team') == null ? null : String(p('team'));
    let took = null;
    return draftWrite(env, div, p('baseSeq'), async (rec) => {
      const ps = rec.picks || [];
      if (!ps.length) return 'this division has no picks to take back';
      /* AN UNDO PUTS BACK WHAT IT UNDID AND NOTHING ELSE. Naming the team is what makes that
         true with two devices in the room: without it, an undo sent while somebody else was
         making a pick would take THEIR pick off instead. */
      if (team != null) {
        if (ps[ps.length - 1].team !== team) {
          return team + ' is not the last pick in this division. The last pick is '
               + ps[ps.length - 1].team + '.';
        }
      }
      took = ps.pop().team;
      rec.picks = ps;
      return '';
    }, (after) => !(after.picks || []).some((x) => x.team === took));
  }

  if (fn === 'draftset') {
    if (draftsFor(who) === 'own') return out({ok: false, why: 'notyours', note: OWN_ONLY_NOTE});
    const div = String(p('div') || '');
    const owners = p('owners');
    const block = p('block');
    const order = p('order');
    return draftWrite(env, div, p('baseSeq'), async (rec) => {
      if (owners != null) {
        const names = [].concat(owners).map((x) => String(x || '').trim());
        if (names.length !== Peloton.DRAFT.SEATS) {
          return 'a division needs exactly ' + Peloton.DRAFT.SEATS + ' owners, and that was '
               + names.length;
        }
        if (names.some((x) => !x)) return 'every one of the nine owners needs a name';
        if (new Set(names).size !== names.length) return 'two owners have the same name';
        rec.owners = names;
      }
      if (block != null && order != null) {
        const b = Number(block);
        const ord = [].concat(order).map(Number);
        if (!(b >= 0 && b < Peloton.DRAFT_BLOCKS.length)) return 'that is not a draft block';
        if (ord.length !== Peloton.DRAFT.SEATS
            || new Set(ord).size !== Peloton.DRAFT.SEATS
            || ord.some((x) => !(x >= 0 && x < Peloton.DRAFT.SEATS))) {
          return 'a draw order is each of the nine seats, once';
        }
        /* A DRAW CANNOT BE REDRAWN ONCE ITS ROUNDS HAVE BEEN PICKED. Changing it would move
           picks already made onto other owners. */
        const first = Peloton.DRAFT_BLOCKS[b][0];
        const done = (rec.picks || []).length;
        if (done > (first - 1) * Peloton.DRAFT.SEATS) {
          return 'that block has already started, so its draw order cannot be changed';
        }
        rec.draws = rec.draws || {};
        rec.draws[b] = ord;
      }
      if (owners == null && (block == null || order == null)) {
        return 'nothing was sent to change';
      }
      return '';
    });
  }

  if (fn === 'draftreset') {
    if (draftsFor(who) === 'own') return out({ok: false, why: 'notyours', note: OWN_ONLY_NOTE});
    const div = String(p('div') || '');
    return draftWrite(env, div, p('baseSeq'), async (rec) => {
      /* THE OWNERS SURVIVE A RESET. They are the same nine every year and retyping them is the
         step nobody wants on draft night. Casey, 1 Nov 2026: "Reset clears whatever he leaves
         behind." That is the picks and the draws. */
      rec.picks = [];
      rec.draws = {};
      return '';
    }, (after) => !(after.picks || []).length);
  }

  if (fn === 'drafttypist') {
    if (draftsFor(who) === 'own') return out({ok: false, why: 'notyours', note: OWN_ONLY_NOTE});
    /* WHO TYPES IS CLAIMED, NOT CONFIGURED, and the page says who holds each division. Nobody
       has to be set up in advance and a typist whose phone dies can hand over. */
    const div = String(p('div') || '');
    const take = String(p('take') || '') !== 'no';
    return draftWrite(env, div, p('baseSeq'), async (rec) => {
      const mine = {div: who.div, seat: who.seat};
      const held = rec.typist;
      if (!take) {
        if (held && (held.div !== mine.div || held.seat !== mine.seat)) {
          return 'somebody else is typing for this division';
        }
        rec.typist = null;
        return '';
      }
      /* TAKING IT OVER IS ALLOWED AND IS RECORDED. A refusal here would strand a division when
         a phone dies, which is the thing this is for. The page says who held it before. */
      rec.typist = {div: mine.div, seat: mine.seat, at: new Date().toISOString(),
                    took_from: held ? {div: held.div, seat: held.seat} : null};
      return '';
    }, null, true);
  }

  /* ---------- the commissioner's half ---------------------------------------------------- */
  if (!isCommish(who)) {
    return out({ ok: false, why: 'notyours',
                 note: 'that part of the page belongs to the commissioner' });
  }

  if (fn === 'codes') {
    const access = await getJSON(env, 'access', []);
    return out({ ok: true, codes: access.flatMap((a) => membersOf(a).map((m) => ({
      div: a.div, seat: a.seat, member: m.id, email: m.email || '', who: memberLabel(m),
      code: m.code, role: m.role || 'owner', status: a.status }))) });
  }

  /* THE ACCESS HISTORY LIVES HERE, BECAUSE THIS IS WHERE THE CHANGES HAPPEN. Casey, 14 Sep 2026:
     the history card on the Access List still pointed at the Log tab of a spreadsheet that no
     longer exists. A page cannot keep this itself -- one commissioner's browser would only ever
     hold the changes that commissioner made, under a sentence promising all of them. Bob changes
     an address on his laptop and Casey has to be able to read it. So it is one list, kept next to
     the access list it describes, and every commissioner reads the same one. */
  /* RETIRING A SEAT TURNS AWAY EVERY DEVICE ON IT AND ISSUES A FRESH CODE. One button, because
     the two always go together: a code somebody else has seen is exactly when you want the old
     devices gone, and a lost phone is exactly when you want a new code. */
  if (fn === 'retire') {
    const access = await getJSON(env, 'access', []);
    const seat = access.find((a) => a.div === p('div') && a.seat === p('seat'));
    if (!seat) return out({ ok: false, why: 'noseat', note: 'no seat by that name' });
    seat.members = membersOf(seat);
    const only = p('member') || p('email');
    const hit = only ? seat.members.filter((m) => m.id === only || m.email === only)
                     : seat.members;
    if (only && !hit.length) {
      return out({ ok: false, why: 'noperson', note: 'nobody by that name is on that seat' });
    }
    for (const m of hit) {
      m.retiredSeq = (m.retiredSeq || 0) + 1;
      m.code = rand(CODE_LEN, CODE_ABC);
    }
    const ids = hit.map((m) => m.id);
    const keys = await getJSON(env, 'keys', {});
    let gone = 0;
    for (const k of Object.keys(keys)) {
      const r = keys[k];
      if (r.div === seat.div && r.seat === seat.seat && ids.indexOf(r.member) >= 0) {
        delete keys[k]; gone++;
      }
    }
    /* RETIRING THE LAST COMMISSIONER'S SIGN-IN IS FINE -- they are still the commissioner, they
       just have a new code. Only a ROLE change can empty the job, and that is checked there. */
    await putJSON(env, 'access', access);
    await putJSON(env, 'keys', keys);
    await noteAccess(env, seat.div, seat.seat,
      'new code issued to ' + hit.map(memberLabel).join(' and ')
      + (gone ? ', ' + gone + ' device' + (gone === 1 ? '' : 's') + ' signed out'
              : ', nothing was signed in'),
      who.email || who.seat);
    return out({ ok: true, gone,
                 codes: hit.map((m) => ({ member: m.id, who: memberLabel(m),
                                          code: m.code })) });
  }

  /* SETTING A SEAT'S ROLE OR STATUS. The Access List is where this is done now; there is no
     spreadsheet behind it to type into any more. */
  if (fn === 'seat') {
    const access = await getJSON(env, 'access', []);
    const seat = access.find((a) => a.div === p('div') && a.seat === p('seat'));
    if (!seat) return out({ ok: false, why: 'noseat', note: 'no seat by that name' });
    seat.members = membersOf(seat);
    /* WHAT TO WRITE IN THE HISTORY, gathered as it happens rather than worked out afterwards
       by comparing two copies. One request can change three things. */
    const said = [];
    const status = p('status');
    /* STATUS IS THE SEAT'S. A seat leaving the league takes its people with it. */
    if (status === 'active' || status === 'inactive') {
      if (seat.status !== status) {
        said.push(status === 'inactive' ? 'seat switched off' : 'seat put back');
      }
      seat.status = status;
    }

    /* ADDING THE SECOND PERSON TO A SEAT. Send the address; they get their own code and start
       as a plain owner. This is how a co-owner is added without touching the first one. */
    const add = p('add');
    let added = null;
    if (add) {
      const addr = String((typeof add === 'string') ? add : (add.email || '')).trim();
      if (!addr) return out({ ok: false, why: 'noaddress', note: 'that had no address on it' });
      if (seat.members.some((m) => m.email && m.email.toLowerCase() === addr.toLowerCase())) {
        return out({ ok: false, why: 'already', note: 'that address is already on that seat' });
      }
      let n = seat.members.length + 1;
      while (seat.members.some((m) => m.id === 'm' + n)) n++;
      added = { id: 'm' + n, email: addr, label: String((add && add.label) || ''),
                code: rand(CODE_LEN, CODE_ABC), role: 'owner', retiredSeq: 0 };
      seat.members.push(added);
      said.push('added ' + addr + ' as a second owner');
    }

    /* ROLE AND ADDRESS BELONG TO A PERSON. Say which one by id or by their current address.
       With one person on the seat there is nothing to choose and it can be left out. */
    const role = p('role'), email = p('email'), label = p('label');
    /* `drafts` BELONGS TO A PERSON TOO, so it has to get into this block or it is never read.
       A request that carries only `drafts` used to fall straight through and change nothing,
       which reads exactly like a permission that will not save. */
    if (role != null || email != null || label != null || p('drafts') != null) {
      const want = p('member');
      const m = want ? seat.members.find((x) => x.id === want || x.email === want)
                     : (seat.members.length === 1 ? seat.members[0] : null);
      if (!m) {
        return out({ ok: false, why: 'whichperson',
                     note: 'that seat has more than one person on it, so say which one' });
      }
      if (role === 'owner' || role === 'commissioner') {
        if ((m.role || 'owner') !== role) {
          said.push(memberLabel(m) + ' made a ' + role);
        }
        m.role = role;
      }
      /* WHO MAY TYPE A DIVISION'S DRAFT. One named division, or nothing. A commissioner may type
         for any of them whatever this says, so there is no way to lock Casey or Bob out.
         IT TAKES EFFECT ON THEIR NEXT REQUEST because `whois` reads this list every time, which
         is what makes handing a division over mid-draft possible. */
      const drafts = p('drafts');
      if (drafts != null) {
        const want = String(drafts).trim().toUpperCase();
        if (want && want !== DRAFT_OWN && DRAFT_DIVS_ALL.indexOf(want) < 0) {
          return out({ ok: false, why: 'nodiv',
                       note: 'the draft is granted for one division, for their own picks, or '
                           + 'for none' });
        }
        if (String(m.drafts || '') !== want) {
          said.push(want === DRAFT_OWN ? memberLabel(m) + ' drafts their own picks'
                  : want ? memberLabel(m) + ' drafts for ' + want
                         : memberLabel(m) + ' no longer drafts');
        }
        m.drafts = want;
      }
      /* CHANGING AN ADDRESS DOES NOT SIGN ANYBODY OUT. The key points at the id, not the
         address, which is the whole reason the id exists. */
      if (email != null) {
        const was = String(m.email || '').trim();
        const now = String(email).trim();
        if (was !== now) said.push('address changed from ' + (was || 'nothing') + ' to '
                                  + (now || 'nothing'));
        m.email = now;
      }
      if (label != null) m.label = String(label).trim();
    }
    /* THE LAST COMMISSIONER CANNOT BE STOOD DOWN. That is the locked room again. */
    if (!anyCommish(access)) {
      return out({ ok: false, why: 'lastone',
                   note: 'that would leave the league with no commissioner' });
    }
    await putJSON(env, 'access', access);
    if (said.length) {
      await noteAccess(env, seat.div, seat.seat, said.join('; '), who.email || who.seat);
    }
    return out({ ok: true, added: added && { member: added.id, code: added.code },
                 members: seat.members.map((m) => ({ member: m.id, email: m.email || '',
                   who: memberLabel(m), role: m.role || 'owner', code: m.code })) });
  }

  /* THE SAME SETTLE THE SCHEDULE RUNS, ASKED FOR BY HAND. Not a second implementation: Run It
     on the page and this call and the Monday schedule all end in settleWeek(). */
  if (fn === 'settle') {
    return out(await settleWeek(env, {week: p('week') == null ? null : Number(p('week')),
                                      force: !!p('force'), by: who.seat}));
  }

  if (fn === 'load') {
    const box = await readState(env);
    const access = await getJSON(env, 'access', []);
    const keys = await getJSON(env, 'keys', {});
    /* WHEN EACH SIGN-IN WAS MADE, NOT ONLY HOW MANY THERE ARE.
     *
     * Casey, 15 Sep 2026: "it's showing that Tom Rush has two devices signed in. He has not been
     * given the link. It shows 10 devices for me, which I'm only signed into my phone and my
     * laptop."
     *
     * The number was honest but the word was not. This counts KEYS -- one is written every time
     * somebody signs in, and nothing ever removes one. Casey has ten because a phone, a laptop, a
     * home-screen icon and the old web address are four different browsers as far as a stored key
     * is concerned, and every sign-in during a fortnight of testing left one behind. Calling that
     * "devices signed in" reads as ten people holding his seat.
     *
     * A count with no dates cannot be judged. The dates come back with it now, so a leftover from
     * testing looks like what it is, and Retire and Issue a New Code clears them.
     */
    const counts = {}, perPerson = {}, whenPerson = {};
    for (const k of Object.keys(keys)) {
      const r = keys[k];
      counts[r.div + '|' + r.seat] = (counts[r.div + '|' + r.seat] || 0) + 1;
      const pk = r.div + '|' + r.seat + '|' + r.member;
      perPerson[pk] = (perPerson[pk] || 0) + 1;
      (whenPerson[pk] = whenPerson[pk] || []).push(r.issued || '');
    }
    for (const pk of Object.keys(whenPerson)) whenPerson[pk].sort();
    return out({ ok: true, rev: box.rev, state: box.state,
                 access: access.map((a) => ({ div: a.div, seat: a.seat, status: a.status,
                   members: membersOf(a).map((m) => ({ member: m.id, email: m.email || '',
                     who: memberLabel(m), role: m.role || 'owner', code: m.code,
                     /* WHICH DIVISION THIS PERSON MAY TYPE THE DRAFT FOR. The Access List draws
                        a picker from it, so it has to come back with the row. */
                     drafts: String(m.drafts || ''),
                     signedIn: perPerson[a.div + '|' + a.seat + '|' + m.id] || 0,
                     signedWhen: whenPerson[a.div + '|' + a.seat + '|' + m.id] || [] })) })),
                 signedIn: counts,
                 accessLog: await getJSON(env, 'accesslog', []),
                 me: { div: who.div, seat: who.seat, email: who.email, role: who.role,
                       drafts: who.drafts || '', may_draft: draftsFor(who) },
                 at: new Date().toISOString() });
  }

  if (fn === 'save') {
    const box = await readState(env);
    const base = p('rev') == null ? null : Number(p('rev'));
    /* THE LOSER OF A RACE IS TOLD, AND HANDED THE CURRENT COPY. Two commissioners on a Monday
       afternoon is a real case, and a silent overwrite is how one of them loses an hour. */
    if (base != null && base !== box.rev) {
      return out({ ok: false, why: 'stale', rev: box.rev, state: box.state,
                   note: 'this was written from an older copy' });
    }
    const rev = box.rev + 1;
    await writeState(env, p('state'), rev);
    return out({ ok: true, rev, at: new Date().toISOString() });
  }

  return out({ ok: false, why: 'unknown', note: 'no such request: ' + fn });
}

/* ---------- SETTLING A WEEK, IN HERE ------------------------------------------------------
 *
 * Casey, 14 Sep 2026: "I'd prefer it to be automatic." It used to be, on a schedule Google kept,
 * and that died with the account.
 *
 * NOTHING ABOUT HOW A WEEK IS DECIDED LIVES HERE. `Peloton.resolve` decides it and `Board.build`
 * works out the four league facts it is handed. Both are the same files the page uses, bundled
 * in above. This function only fetches, calls, and writes down -- if it started making a
 * judgement of its own, the automatic Monday and the manual one could part company.
 *
 * THE BOARD IS FETCHED, NOT STORED. It is published beside this Worker's own source, so the
 * board a week is settled against is the board that is actually on the site. A copy kept in KV
 * would go stale the first time a rebuild was not pushed.
 */
const BOARD_URL = 'https://cdwiedeman-cpu.github.io/owners-league-dashboard/backend/board.json';

/* ONE READER, TWO CALLERS. The settle and a first come claim both have to be answered against
   the board that is actually on the site, and a second fetch written out longhand is how the two
   come to be answered against different boards. Returns null when it cannot be read, and each
   caller says what that means in its own words. */
async function readBoard() {
  try {
    const b = await fetch(BOARD_URL, {cf: {cacheTtl: 60}}).then((r) => r.json());
    return (b && b.teams && b.teams.length) ? b : null;
  } catch (e) {
    return null;
  }
}

/* ARIZONA DOES NOT MOVE ITS CLOCKS. UTC-7 all year, so this is right in January and in July --
   do not "fix" it in March. The league runs on AZ time and every date in the state is AZ. */
function azNow(at) {
  const d = at ? new Date(at) : new Date();
  return new Date(d.getTime() - 7 * 3600 * 1000);
}
const azDay = (at) => azNow(at).toISOString().slice(0, 10);

/* ---- IS THIS MOMENT THE ONE THE LEAGUE SETTLES ON? ------------------------------------------
 *
 * Casey, 4 Oct 2026, a Sunday: "we had the auto process turned on and it ran it tonight,
 * Sunday ... It's not supposed to run on Sundays. It's supposed to run on Mondays at four
 * o'clock." Eight lists for week 4 were settled a day early.
 *
 * Nothing stood between a firing and a settled week except the cron expression, and a cron is a
 * second store of a fact this file can work out for itself. `azNow` shifts by seven hours and
 * Arizona keeps no daylight saving, so the UTC fields of the result read as Arizona wall clock
 * all year. Day 1 is Monday; 16 is 4:00pm.
 */
function scheduleOK(at) {
  const az = azNow(at);
  const day = az.getUTCDay(), hour = az.getUTCHours();
  return {
    ok: day === 1 && hour >= 16,
    az: az.toISOString().slice(0, 16).replace('T', ' ') + ' AZ',
    day, hour,
  };
}

/* ---- THE DAY WEEK N's LISTS CLOSE ------------------------------------------------------------
 * A league week runs Tuesday to Monday, and week N's lists close at 4:00pm AZ on the Monday that
 * ENDS week N -- week 1's Tuesday, plus (N-1) weeks, plus six days. Before that day every list is
 * still being edited, so settling them is wrong whoever asked. Derived, never typed. */
function weekCloses(week, week1) {
  /* ONE IMPLEMENTATION, IN board.js, which the page reads too. It lived here and the page had
     none, so the page could not tell when a claim would take effect -- which is how a claim came
     to be decided against today instead. */
  return Board.weekCloses(week, week1);
}

/* ---- IS THIS MOMENT INSIDE THE FIRST COME WINDOW? -------------------------------------------
 *
 * Monday 4:00pm AZ to Tuesday 5:00pm AZ, and the LEAGUE decides that, not the page. Until
 * 5 Oct 2026 nothing on this side of the wire decided anything about a claim at all: the owner's
 * own browser ran the rules, wrote the new roster into that one device, and told the owner they
 * had won. Nothing was sent. Mark Secrest was told he had won a pro team that the league had
 * never heard of, and two owners could each have been told they won the same team, because each
 * was being answered by their own copy.
 *
 * FIRST COME, FIRST SERVED IS A RACE BETWEEN 27 PEOPLE, AND ONLY ONE PLACE CAN REFEREE A RACE.
 * That is this file. `scheduleOK` is its sibling and the same reasoning applies: a window the
 * page draws a chip from is a second store of a fact, and the second store is the one that lies.
 *
 * Day 1 is Monday and day 2 is Tuesday, out of `azNow`, whose UTC fields read as Arizona wall
 * clock all year because Arizona keeps no daylight saving.
 */
function claimWindowOK(at) {
  const az = azNow(at);
  const day = az.getUTCDay(), hour = az.getUTCHours();
  const ok = (day === 1 && hour >= 16) || (day === 2 && hour < 17);
  return {
    ok, day, hour,
    az: az.toISOString().slice(0, 16).replace('T', ' ') + ' AZ',
    rule: 'Monday 4:00pm AZ to Tuesday 5:00pm AZ',
  };
}

/* ---- WHICH WEEK A CLAIM BELONGS TO ----------------------------------------------------------
 * The window straddles a league week boundary: a league week runs Tuesday to Monday, so the
 * Monday half is the week that has just closed and the Tuesday half is already the next one.
 * A claim belongs to the week that closed, on BOTH halves, because it is the answer to that
 * week's settle. Stamped from the clock alone it read 5 on the Tuesday and 4 on the Monday, and
 * one window cannot write two weeks. This is the same rule `fcfsWeek()` applies on the page.
 */
function claimWeek(at, week1) {
  /* ONE IMPLEMENTATION, IN board.js, because the page needs the same correction and did not have
     it: a trade entered on the Tuesday is in the window that is CLOSING. */
  return Board.claimWeekOf(azDay(at), week1);
}

function weekOf(day, week1) {
  const w1 = Date.parse((week1 || '2026-09-08') + 'T00:00:00Z');
  const n = Math.floor((Date.parse(day + 'T00:00:00Z') - w1) / 604800000) + 1;
  return n < 0 ? 0 : n;
}

const when0 = () => new Date().toISOString();
async function settleWeek(env, opts) {
  const o = opts || {};
  const board = await readBoard();
  if (!board) {
    return {ok: false, why: 'noboard', note: 'the board could not be read, so nothing was settled'};
  }
  const box = await readState(env);
  const s = box.state;
  if (!s) return {ok: false, why: 'empty', note: 'the league has not been set up yet'};

  /* THE DAY IS THE MOMENT THIS WAS FIRED AT. `scheduled()` has always passed `at` and this line
     has always ignored it, so the day used was whenever the code happened to run. On a cron that
     fires on time those are the same; on a retry, a queued invocation or a replay they are not,
     and the week number is worked out from this. */
  const day = o.day || azDay(o.at);
  const week = o.week != null ? Number(o.week) : weekOf(day, board.week1);

  /* ---- A WEEK CANNOT BE SETTLED BEFORE ITS LISTS HAVE CLOSED --------------------------------
   *
   * Casey, 4 Oct 2026, a Sunday: "we had the auto process turned on and it ran it tonight,
   * Sunday ... It's not supposed to run on Sundays. It's supposed to run on Mondays at four
   * o'clock."
   *
   * Eight lists for week 4 were settled a day early. Nothing stopped it, because the only thing
   * standing between a firing and a settled week was the cron expression -- and a cron is a
   * second store of a fact that this file can work out for itself. WORKED OUT, NEVER TRUSTED:
   * week N's lists close at 4:00pm AZ on the Monday that ENDS week N, which is week 1's Tuesday
   * plus (N-1) weeks plus six days. Before that day, every list is still being edited and
   * settling them is wrong whoever asked.
   *
   * `force` still goes through, because that is a commissioner deliberately re-running a week
   * they have already seen.
   */
  if (!o.force) {
    const closes = weekCloses(week, board.week1);
    if (day < closes) {
      return {ok: false, why: 'early', week, closes, day,
              note: `week ${week} is still open -- its lists close at 4:00pm AZ on ${closes}`};
    }
  }

  /* A WEEK IS SETTLED ONCE. The schedule could fire twice, or fire after somebody pressed Run It,
     and settling again would move rosters a second time on requests that are already spent. */
  if (!o.force && s.ranWeeks && s.ranWeeks[week]) {
    return {ok: false, why: 'already', week, note: 'that week has already been settled'};
  }

  /* THE SAME SELECTION THE PAGE MAKES, out of the same file. The first version of this built a
     map keyed by seat and skipped both filters; the resolver wants a LIST, and a draft nobody
     sent is not an entry. */
  const pending = Board.pending(s.requests, week);
  if (!pending.length) {
    /* NOTHING TO DO IS NOT A FAILURE, and the week is still marked as run so the schedule does
       not come back to it every hour. */
    s.ranWeeks = s.ranWeeks || {};
    s.ranWeeks[week] = {at: new Date().toISOString(), n: 0, by: o.by || 'schedule'};
    await writeState(env, s, box.rev + 1);
    return {ok: true, week, settled: 0, note: 'nobody sent a list, so there was nothing to settle'};
  }

  /* A WEEK THE SCHEDULE SETTLED MUST BE UNDOABLE TOO. Run It on the page took a snapshot before
     it moved anything; this did not, so the first automatic Monday would have been the one week
     of the season with no way back. The shape is exactly what `doUndo()` on the page reads --
     two stores of one fact, written by one function each, so they have to agree on the shape. */
  const snap = {
    rosters: JSON.parse(JSON.stringify(s.rosters || {})),
    requests: JSON.parse(JSON.stringify(s.requests || {})),
    acquiredAt: JSON.parse(JSON.stringify(s.acquiredAt || {})),
    logLen: (s.log || []).length,
    week, at: when0(),
  };

  const league = Board.build({
    teams: board.teams, rosters: s.rosters, acquiredAt: s.acquiredAt,
    today: day, claimFrom: Board.effectiveOf(week, board.week1),
    divisions: board.divisions, rules: board.rules,
    droppedAt: Board.droppedOn(s.log, board.week1),
  });
  const res = Peloton.resolve({league, requests: pending, week,
                               seed: s.seed || 'RFL', fee: board.rules.trade_cost});

  s.rosters = res.rosters;
  s.acquiredAt = s.acquiredAt || {};
  const when = new Date().toISOString();
  (res.log || []).forEach((e) => {
    const k = e.div + '|' + e.owner;
    (s.acquiredAt[k] = s.acquiredAt[k] || {})[e['in']] = String(e.effective || day).slice(0, 10);
    s.log = s.log || [];
    s.log.unshift(Object.assign({when}, e));
  });
  /* THE LISTS IT SETTLED ARE KEPT BESIDE THE ANSWERS. Every row that was there gets an outcome
     line, so the answers already say what was asked for -- but only for the rows that survived
     to 4:00pm. Keeping the lists themselves means the record shows what the week STARTED with,
     which is the question asked when a row is missing rather than refused. Row shapes only, as
     they were sent. */
  s.results = {week, at: when, results: res.results, log: res.log,
               pending: pending.map((r) => ({div: r.div, seat: r.seat, week: r.week,
                                             submitted: r.submitted || null,
                                             rows: r.rows || []}))};
  /* `since` IS THE LOG LENGTH AFTER THE RUN, which is what tells the page what arrived
     afterwards -- a first come claim taken between the run and the undo. */
  /* ---- A LIST THE SETTLE DID NOT ACT ON IS NOT DELETED WITH THE ONES IT DID ----------------
   * This was `s.requests = {}`. It emptied every pending list without ever asking which ones had
   * actually been settled, so a list skipped for any reason was wiped in the same breath and left
   * no trace in the record, on the card, or in the log. That is what made Jay McCarroll's three
   * trades unrecoverable rather than merely late on 9 Nov 2026.
   * A SETTLE DELETES WHAT IT SETTLED. Anything else stays where it is and is NAMED, so a skipped
   * list is still sitting there on Tuesday morning instead of having to be reconstructed from an
   * owner's memory. An empty list is cleared too -- there is nothing in it to lose. */
  const settledKeys = new Set(pending.map((r) => r.div + '|' + r.seat));
  const skipped = [];
  for (const k of Object.keys(s.requests || {})) {
    const r = s.requests[k] || {};
    const n = (r.rows || []).length;
    if (settledKeys.has(k) || !n) { delete s.requests[k]; continue; }
    skipped.push({seat: k, week: r.week == null ? null : Number(r.week), n: n,
                  submitted: r.submitted || null,
                  why: Number(r.week) !== Number(week)
                         ? 'stamped week ' + r.week + ', and this run settled week ' + week
                         : !r.submitted ? 'it was typed and never sent'
                         : 'the run did not act on it'});
  }
  s.results.skipped = skipped;
  snap.since = (s.log || []).length;
  s.undo = snap;
  s.ranWeeks = s.ranWeeks || {};
  const prev = s.ranWeeks[week];
  s.ranWeeks[week] = {at: when, n: (prev ? prev.n : 0) + (res.log || []).length,
                      by: o.by || 'schedule'};
  await writeState(env, s, box.rev + 1);
  return {ok: true, week, settled: (res.log || []).length, at: when};
}

/* NAMED SO A SUITE CAN ASK THEM DIRECTLY. A Worker ignores extra named exports; a check written
   against a second copy of this arithmetic would be the bug it is meant to catch. */
export { scheduleOK, weekCloses, weekOf, azDay, claimWindowOK, claimWeek };
/* AND THE TWO THE CLAIM IS DECIDED AGAINST. A claim takes effect the day after its window
   closes, and `Board.build` counts a claim's games from that day, so a suite has to be able to
   ask both without reimplementing either. */
export const effectiveOf = (week, week1) => Board.effectiveOf(week, week1);
export const buildBoard = (o) => Board.build(o);

export default {
  /* MONDAY, 4:00pm ARIZONA. The cron is `0 23 * * MON` in UTC, which is Monday 16:00 AZ all year
     because Arizona does not observe daylight saving. THE DAY IS SPELLED OUT because Cloudflare
     counts weekdays from Sunday = 1, so the `1` this used to say meant SUNDAY, and that is how
     week 4 came to be settled on 4 Oct 2026.
     IT IS A SWITCH, NOT A LAW. `autoPeloton` is the same flag the Run It tab already shows as
     Automatically / I Do It Myself. Set to do-it-myself, this fires and does nothing, and the
     commissioner presses the button when they are ready. */
  async scheduled(event, env, ctx) {
    try {
      /* ---- THE SCHEDULE IS A TRIGGER, NOT AN AUTHORITY ------------------------------------
       *
       * This used to settle whenever it was called. The cron says Monday and the week was
       * settled on a Sunday, so the cron the back end is actually running on is not the one in
       * wrangler.jsonc -- most likely a trigger left behind from the months the Worker was
       * uploaded by hand through the Cloudflare dashboard. THAT IS NOT KNOWABLE FROM IN HERE,
       * and it does not need to be: a firing on the wrong day now does nothing.
       *
       * ARIZONA, WORKED OUT FROM THE MOMENT IT WAS FIRED AT. `azNow` shifts by seven hours and
       * Arizona keeps no daylight saving, so the UTC fields of the result read as Arizona wall
       * clock all year. Day 1 is Monday. Sixteen is 4:00pm.
       *
       * IT IS WRITTEN DOWN WHEN IT REFUSES. A scheduled run has nobody watching it, and a
       * Monday that quietly did not happen looks exactly like a Monday that was never due.
       */
      const at = (event && event.scheduledTime) || Date.now();
      const when = scheduleOK(at);
      if (!when.ok) {
        try {
          await putJSON(env, 'lastScheduleSkip', {
            at: new Date(at).toISOString(), az: when.az,
            note: 'the schedule fired outside Monday 4:00pm AZ, so nothing was settled',
          });
        } catch (e2) {}
        return;
      }
      const box = await readState(env);
      const s = box.state;
      if (!s) return;
      if (s.autoPeloton === false) return;
      await settleWeek(env, {at, by: 'schedule'});
    } catch (e) {
      /* A SCHEDULED RUN HAS NOBODY WATCHING IT. Swallowing the error would leave a Monday that
         quietly did not happen, so it is written where the next person to look will find it. */
      try {
        await putJSON(env, 'lastScheduleError',
          {at: new Date().toISOString(), note: String((e && e.message) || e)});
      } catch (e2) {}
    }
  },

  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    try {
      if (!env.RFL) {
        return out({ ok: false, why: 'nokv',
                     note: 'this Worker has no KV namespace bound to it as RFL' });
      }
      return await handle(request, env);
    } catch (err) {
      /* AN ERROR IS AN ANSWER, NOT A BLANK PAGE. The trades page shows what came back, and
         "could not be read" with a reason beats a spinner that never stops. */
      return out({ ok: false, why: 'error', note: String((err && err.message) || err) });
    }
  },
};
