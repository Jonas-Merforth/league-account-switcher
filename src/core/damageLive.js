import { DamageIpReader } from './damageIpCapture.js';
import { DamageWire, readDamageSession } from './damageWire.js';
import { elfHash } from './spellHash.js';
import { damagePacketOwner } from './livePacketReader.js';
import { protocol16_22 } from './liveProtocol.js';
import { DamageTracker, DEFAULT_FIGHT_GAP } from './damageTracker.js';
import { DamageSourceNames, ITEM_ORIGIN, RUNE_ORIGIN, basicAttackHashes, championModelName, critAttackHashes, labelSources } from './damageSources.js';
import { TeamLiveEstimate } from './damageTeamLive.js';
import { HealingTracker, antiHealAdvice, antiShieldAdvice, fitThorns, isAntiHealItem, isAntiShieldItem, judgeOwnWounds, judgeSecondWounds, stoppable } from './healingTracker.js';
import { GoldTracker, isAramGame } from './goldTracker.js';
import { PenetrationTracker } from './penetrationTracker.js';
import { DEFAULT_DAMAGE_ITEMS, goldAfter } from './penetrationItems.js';
import { AdviceHold } from './adviceHold.js';
import { DefenseTracker } from './defenseTracker.js';
import { classifyPlayer } from './playerRole.js';
import { StableRoster } from './stableRoster.js';
import { readChampionReplication } from './liveReplication.js';
import { summarizeCombat, summarizeTeammate } from './itemOptimizer/combatEvents.js';

const RECAP_PAIR_WINDOW_MS = 2;
const MAX_FIGHT_MARKERS = 100_000;
// Death Recap counts ultimates and summoner spells even before they hit.
const FIRST_RECAP_SLOT = 3;
const LAST_RECAP_SLOT = 5;
// Thornmail and Bramble Vest wound enemies who hit their owner. Other Wounds
// items wound the enemies their owner damages.
const REFLECT_WOUND_ITEMS = new Set([3075, 3076]);
// Basic attacks use spell slots 64 to 81 (attacks, then critical attacks).
const FIRST_ATTACK_SLOT = 64;
const LAST_ATTACK_SLOT = 81;
const ATTACK_HIT = 4;
const SHIELD_RECEIVED = 241;
// The kind League gives heals from lifesteal and omnivamp, and heals that come
// from the map. The base heal was matched to 60 of 65 shopping trips.
const LIFESTEAL_KIND = 0x756;
const MAP_HEALS = new Map([[0x0191c3a3, 'Health packs'], [0x08da1806, 'At the base'], [0x0d1a6365, 'Jungle camps']]);
// Matched to the rune pages of all recorded games.
const RUNE_HEALS = new Map([[0x015903a5, 'Triumph'], [0x0aecea51, 'Conqueror'], [0x0e9c7a13, 'Fleet Footwork'], [0x0377af31, 'Grasp of the Undying']]);
// The root of heals that no spell started. Without a script and an effect it was
// Slime Time in all three Mayhem games that had it, and in no other game.
const NO_SPELL = 0x05bf74f4;
// The upgrade still heals with the script of the item it was built from.
const ROD_OF_AGES = elfHash('6657');
const CATALYST = elfHash('3803');
const MAX_HEAL_SOURCES = 12;
const ROLE_HOLD_SECONDS = 30;
const sourceKey = (event) =>
  [event.candidateHash, event.candidateScriptHash, event.candidateMissileHash].map((hash) => (hash >>> 0).toString(16)).join(':');

export class DamageLive {
  constructor(file, fightGap = DEFAULT_FIGHT_GAP, { readSpellNames } = {}) {
    this.reader = new DamageIpReader(file);
    this.protocol = protocol16_22;
    this.tracker = new DamageTracker({ fightGap });
    this.sourceNames = new DamageSourceNames();
    this.readSpellNames = readSpellNames;
    this.pending = [];
    this.anchors = [];
    this.heroModels = new Map();
    this.takedowns = new Map();
    // What healed the local player, by cause.
    this.ownHeals = new Map();
    this.heldRole = null;
    this.inferredHeroes = new Map();
    this.heroes = this.heroModels;
    this.rosterOrder = null;
    this.rosterModels = new Set();
    this.rosterNames = new Map();
    this.rosterTeams = new Map();
    this.teamLive = this.newTeamLive();
    this.fightMarkers = [];
    this.fightCasts = [];
    this.teamLiveLoss = 0;
    this.healing = new HealingTracker();
    this.gold = new GoldTracker();
    this.penetration = new PenetrationTracker();
    this.penetrationHold = new AdviceHold();
    this.defense = new DefenseTracker();
    this.defenseHold = new AdviceHold();
    this.roster = new StableRoster();
    this.championRoles = new Map();
    this.critHashes = new Map();
    this.antiHealItems = null;
    this.antiHealHolders = [];
    this.woundHolders = new Map();
    this.woundCursor = 0;
    this.attackHashes = new Map();
    this.flaggedHealers = new Set();
    this.lastAntiShield = null;
    this.antiShieldItems = null;
    this.antiShieldHolders = [];
    this.isAram = false;
    this.heroSpawnLoss = false;
    this.owner = null;
    this.actionOwners = new Set();
    this.damageRecipients = new Set();
    this.ownerVerified = false;
    this.ownerConflict = false;
    this.clockLoss = false;
    this.lastGameTime = null;
    // Game times the player died at, for the item optimizer.
    this.ownDeaths = [];
    // Stats of every champion, for the item optimizer's advice to teammates.
    this.sheets = new Map();
    this.maxReadPasses = 8;
    this.unverifiedHotfix = false;
    this.protocolError = null;
    this.hotfixStats = { decoded: 0, markerOk: 0, markerNulls: 0, firstActiveGameTime: null };
  }
  noteHotfixDecoded() {
    this.hotfixStats.decoded++;
  }
  failHotfix() {
    if (!this.unverifiedHotfix || this.protocolError) return;
    this.protocolError = 'This League hotfix changed game packets and is unsupported by Live Stats.';
  }
  checkHotfixHealth() {
    if (!this.unverifiedHotfix || this.protocolError || !this.wire) return;
    const decoded = this.hotfixStats.decoded + (this.wire.stats.batchDecoded || 0);
    if (this.wire.stats.dispatched > 0 && this.lastGameTime >= 1) {
      this.hotfixStats.firstActiveGameTime ??= this.lastGameTime;
    }
    if (decoded === 0 && this.wire.stats.dispatched >= 150 && this.hotfixStats.firstActiveGameTime !== null &&
        this.lastGameTime >= 15 && this.lastGameTime - this.hotfixStats.firstActiveGameTime >= 15) {
      this.failHotfix();
    }
  }
  initialize(log) {
    if (this.wire) return;
    const session = readDamageSession(log);
    if (!session) return;
    this.server = session.server;
    this.serverPort = session.port;
    this.unverifiedHotfix = !!session.unverifiedHotfix;
    const protocol = this.protocol = session.protocol;
    this.wire = new DamageWire({ ...session,
      onProtocolError: () => this.failHotfix(),
      onTakedown: (event) => { this.noteHotfixDecoded(); this.addTakedown(event); },
      onSupport: (event) => {
        this.noteHotfixDecoded();
        if (event.support === 'shield') {
          this.healing.shieldGrant(event);
          if (event.kind === SHIELD_RECEIVED && event.targetId === this.owner) this.noteSustain(event);
          return;
        }
        // The estimate settles the hits before this heal first, so the heal
        // is checked against every Wounds contact that precedes it.
        this.teamLive[event.support](event);
        this.noteWounds(event.time);
        if (event.support !== 'heal') return;
        this.healing.heal(event);
        if (event.targetId !== this.owner) return;
        this.noteSustain(event);
        const key = this.healKey(event);
        this.ownHeals.set(key, (this.ownHeals.get(key) || 0) + event.amount);
      },
      onPacket: ({ type, fields, direction, time }) => {
        if (direction === 'in' && (type === protocol.marker || type === protocol.replication)) {
          this.readTeamLive(type, fields, time);
          return;
        }
        if (direction === 'in' && type === protocol.spellCast) {
          this.readSpellCast(fields, time);
          return;
        }
        if (direction === 'in' && (type === protocol.recapOwner || type === protocol.recap)) {
          this.readDeathRecap(type, fields, time);
          return;
        }
        if (type === protocol.heroSpawn && direction === 'in') {
          let hero;
          try { hero = protocol.fields.decodeDamageHeroSpawn(fields); }
          catch { this.heroSpawnLoss = true; this.failHotfix(); return; }
          if (!hero) return;
          this.noteHotfixDecoded();
          const model = hero.model.toLowerCase();
          const existing = this.heroModels.get(hero.id);
          this.heroModels.set(hero.id, existing === undefined || existing === model ? model : null);
          this.verifyOwner();
          this.refreshHeroes();
          return;
        }
        if (type === protocol.ownerAction && direction === 'out' && !this.ownerVerified) {
          let owner;
          try { owner = damagePacketOwner(fields); }
          catch { this.failHotfix(); return; }
          this.observeActionOwner(owner);
        }
      },
      onDamage: (event) => {
        this.noteHotfixDecoded();
        const incoming = event.statDirection === 'incoming';
        if (incoming && !this.ownerVerified) this.observeDamageRecipient(event.candidateTargetNetId);
        if (incoming && this.ownerVerified && event.candidateTargetNetId !== this.owner) return;
        if (this.owner && (incoming ? event.candidateTargetNetId : event.candidateSourceNetId) === this.owner) {
          // In stream order, so the estimate can take these out of the health drop that follows.
          this.teamLive.ownHit({ sourceId: event.candidateSourceNetId, targetId: event.candidateTargetNetId,
            amount: event.candidateAmount, time: this.gameTimeAt(event.time, 5000) });
          this.noteWounds(event.time);
          this.noteOwnContact(event, incoming);
          // Your own Thornmail only wounds basic attackers, which your own hits can tell apart.
          if (incoming && this.woundHolders.get(this.owner) === 'reflect' && this.isBasicAttack(event)) {
            this.healing.wound(event.candidateSourceNetId, event.time);
          }
        }
        if (this.pending.length >= 200000) { this.clockLoss = true; return; }
        // Resistances and health change within a fight, so keep the values of this moment.
        if (event.statDirection !== 'incoming') event.target = this.penetration.hitContext(event.candidateTargetNetId, null);
        this.pending.push(event);
      }
    });
  }
  observeActionOwner(id) {
    if (!id || this.ownerVerified || this.actionOwners.has(id)) return;
    this.actionOwners.add(id);
    this.resolveActionOwner();
  }
  observeDamageRecipient(id) {
    if (!id || this.damageRecipients.has(id)) return;
    this.damageRecipients.add(id);
    if (this.actionOwners.has(id)) this.resolveActionOwner();
  }
  resolveActionOwner() {
    // Temporary units can both act and deal damage. The received-damage
    // counter provides independent evidence when the opening spawns are gone.
    const matches = [...this.actionOwners].filter(id => this.damageRecipients.has(id));
    if (matches.length === 1) this.setOwner(matches[0], false);
    else if (this.actionOwners.size === 1) this.setOwner([...this.actionOwners][0], false);
    else this.ownerConflict = true;
  }
  verifyOwner() {
    if (this.ownerVerified || !this.rosterOrder) return;
    const { models, me, teams } = this.rosterOrder;
    const model = models[me];
    // A spectator lineup identifies mirrored picks by slot and team as well.
    if (this.teamIds?.size === models.length) {
      const ids = [...this.teamIds.keys()].sort((a, b) => a - b);
      if (ids.every((id, i) => id === ids[0] + i && this.teamIds.get(id) === teams[i] &&
          (!this.heroModels.has(id) || this.heroModels.get(id) === models[i]))) {
        this.setOwner(ids[me], true);
        return;
      }
    }
    if (models.includes(null) || models.indexOf(model) !== models.lastIndexOf(model)) return;
    const matches = [...this.heroModels].filter(([, spawned]) => spawned === model);
    if (matches.length !== 1) return;
    this.setOwner(matches[0][0], true);
  }
  setOwner(id, verified) {
    if (this.owner && this.owner !== id) {
      // Older hits were filtered with a provisional ID. Keep the coverage
      // warning and discard any totals, recaps or estimates credited to it.
      this.clockLoss = true;
      this.tracker.reset({ gameId: this.tracker.gameId, startedAt: this.tracker.startedAt });
      this.beforeRecording = null;
      this.deathRecap = null;
      this.recapCandidate = null;
      this.recapOwnerUpdateAt = undefined;
      this.teamLive = this.newTeamLive();
      this.woundCursor = 0;
      this.penetration.resetHits();
      this.penetrationHold.reset();
      this.ownHeals.clear();
      this.heldRole = null;
      this.defense.reset();
      this.defenseHold.reset();
      this.fightMarkers = [];
    }
    this.owner = id;
    this.ownerVerified = verified;
    this.ownerConflict = false;
    this.teamLive.setOwner(id);
    this.inferHeroes();
    this.refreshTeams();
  }
  // Markers and health updates feed the live estimate for all ten players.
  readTeamLive(type, fields, time) {
    const { fields: decoder, marker } = this.protocol;
    try {
      if (type === marker) {
        const event = decoder.decodeCombatMarker(fields);
        if (!event) {
          this.hotfixStats.markerNulls++;
          if (this.hotfixStats.markerNulls >= 10 && this.hotfixStats.markerOk === 0) this.failHotfix();
          return;
        }
        this.hotfixStats.markerOk++;
        this.noteHotfixDecoded();
        this.teamLive.marker(event);
        if (this.teamLive.teams.has(event.owner) || this.heroes.has(event.owner)) {
          this.healing.marker(event.owner, { champion: !!event.champion, time });
        }
        if (event.champion && event.owner === this.owner && !this.ownerConflict &&
            event.time !== this.fightMarkers.at(-1)?.time) {
          if (this.fightMarkers.length >= MAX_FIGHT_MARKERS) this.fightMarkers.splice(0, MAX_FIGHT_MARKERS / 2);
          this.fightMarkers.push({ time: event.time, packetTime: time });
        }
        return;
      }
      const { time: tick, vector } = decoder.decodeReplication(fields);
      this.noteHotfixDecoded();
      this.teamLive.replication({ time: tick, at: time });
      this.healing.replication(tick, time);
      const isChampion = (id) => this.teamLive.teams.has(id) || this.heroes.has(id);
      for (const update of readChampionReplication(vector, isChampion, { sheets: true })) {
        if (update.sheet || update.maxHealth !== undefined) {
          this.sheets.set(update.id, { ...this.sheets.get(update.id), ...update.sheet, ...(update.maxHealth > 0 && { maxHealth: update.maxHealth }) });
        }
        if (update.health !== undefined && this.teamLive.teams.has(update.id)) {
          this.teamLive.health({ id: update.id, health: update.health });
        }
        if (update.health !== undefined || update.maxHealth !== undefined || update.shield !== undefined ||
            update.physShield !== undefined || update.magicShield !== undefined) {
          this.healing.vital(update);
        }
        if (update.goldTotal !== undefined) this.gold.setLocalTotal(update.goldTotal);
        if (update.armor !== undefined || update.mr !== undefined ||
            update.bonusArmor !== undefined || update.bonusMr !== undefined ||
            update.maxHealth !== undefined || update.health !== undefined) {
          this.penetration.resist(update, update.health === 0 ? this.gameTimeAt(time, 5000) : null);
        }
      }
    } catch { this.teamLiveLoss++; this.failHotfix(); }
    finally { this.noteWounds(time); }
  }
  // Casts only refine the live fight timer, so an unreadable one is skipped.
  readSpellCast(fields, time) {
    let cast;
    try { cast = this.protocol.fields.decodeSpellCast(fields); }
    catch { return; }
    if (!cast || cast.slot < FIRST_RECAP_SLOT || cast.slot > LAST_RECAP_SLOT) return;
    const gameTime = this.gameTimeAt(time, 5000);
    if (gameTime === null) return;
    if (this.fightCasts.length >= MAX_FIGHT_MARKERS) this.fightCasts.splice(0, MAX_FIGHT_MARKERS / 2);
    this.fightCasts.push({ sourceId: cast.sourceId, time: gameTime, packetTime: time });
  }
  // Allies who own a Wounds item, by champion object ID.
  refreshWoundHolders() {
    const holders = new Map();
    const myTeam = this.ownerConflict ? undefined : this.teamLive.teams.get(this.owner);
    if (myTeam) {
      for (const [id, model] of this.heroes) {
        if (this.teamLive.teams.get(id) !== myTeam) continue;
        const name = this.rosterNames.get(model) || model;
        const holder = this.antiHealHolders.find((entry) => entry.side === 'ally' && entry.name === name);
        if (holder) holders.set(id, holder.reflect ? 'reflect' : 'hit');
      }
    }
    this.woundHolders = holders;
    this.healing.trackWounds(holders.size > 0);
  }
  // Marks enemies as wounded from the hits the team estimate has attributed
  // since the last call. `time` is the packet time, like the heal events.
  noteWounds(time) {
    const events = this.teamLive.events;
    if (!this.woundHolders.size) { this.woundCursor = events.length; return; }
    for (; this.woundCursor < events.length; this.woundCursor++) {
      const { sourceId, targetId } = events[this.woundCursor];
      if (this.woundHolders.get(sourceId) === 'hit') this.healing.wound(targetId, time);
      // A teammate's Thornmail is credited for every hit, abilities included.
      else if (this.woundHolders.get(targetId) === 'reflect' && targetId !== this.owner) this.healing.wound(sourceId, time);
    }
  }
  // Where your own Wounds would have landed, whichever item you had bought.
  noteOwnContact(event, incoming) {
    const other = incoming ? event.candidateSourceNetId : event.candidateTargetNetId;
    if (!this.heroes.has(other)) return;
    if (incoming) { if (this.isBasicAttack(event)) this.healing.touch(other, event.time, 'thorns'); return; }
    for (const line of ['physical', 'magic']) if (event.schools?.[line] > 0) this.healing.touch(other, event.time, line);
  }
  // The attack itself, also when an ability empowers it. Items, burns, runes
  // and augments that ride on an attack are effects of their own.
  isBasicAttack(event) {
    if (event.hitKind === ATTACK_HIT) return event.candidateHash !== ITEM_ORIGIN;
    if (event.hitKind || ['item', 'augment', 'rune'].includes(this.sourceNames.describe(event.candidateScriptHash)?.kind)) return false;
    if (event.candidateSlot >= FIRST_ATTACK_SLOT && event.candidateSlot <= LAST_ATTACK_SLOT) return true;
    const id = event.candidateSourceNetId;
    const model = this.heroes.get(id);
    if (!model) return false;
    let cached = this.attackHashes.get(id);
    if (cached?.model !== model) this.attackHashes.set(id, cached = { model, hashes: basicAttackHashes(model) });
    return cached.hashes.has(event.candidateHash);
  }
  // Some attacks are labelled with the ability or item that fired them.
  // Keep the original label in the damage breakdown, but scale the attack
  // itself with AD and crit in the shop comparison.
  penetrationGroup(event, key) {
    const source = this.sourceNames.label(key);
    if (source.group === 'item' && source.name === this.sourceNames.items.get(3085)) return 'attack';
    if (source.group === 'ability' && source.slot === 'P' && this.sourceNames.model?.toLowerCase() === 'xayah') return 'attack';
    if ((source.group === 'ability' || source.group === 'other') && this.isBasicAttack(event)) return 'attack';
    return source.group;
  }
  // The item whose effect dealt this hit, so selling it can be weighed.
  penetrationItem(key) {
    const source = this.sourceNames.label(key);
    return source.group === 'item' ? source.name : null;
  }
  // Champion object IDs to teams, from the roster or from spectator stat blocks.
  setTeamIds(teams) {
    this.teamIds = teams;
    this.verifyOwner();
    this.refreshTeams();
  }
  refreshTeams() {
    if (this.teamIds) { this.teamLive.setTeams(this.teamIds); return; }
    // A champion keeps its team. Keep what the roster showed while a
    // possession makes two players read as one champion.
    this.rosterTeamIds ??= new Map();
    for (const [id, model] of this.heroes) {
      const team = this.rosterTeams.get(model);
      if (team) this.rosterTeamIds.set(id, team);
    }
    for (const id of this.rosterTeamIds.keys()) if (!this.heroes.get(id)) this.rosterTeamIds.delete(id);
    this.teamLive.setTeams(this.rosterTeamIds);
  }
  newTeamLive() { return new TeamLiveEstimate({ onKill: (kill) => this.completeKill(kill) }); }
  // The final hit stands in until the whole fight before a kill is known.
  completeKill({ sourceId, targetId, final, amount, estimated }) {
    const row = this.takedowns.get(sourceId + '/' + targetId);
    if (!row?.finalHits) return;
    row.onKills += amount - final;
    if (estimated) row.estimated = true;
  }
  // Keep the victim ID too. The roster may arrive after the packet, and
  // only opposing champion pairs belong in the team comparison.
  addTakedown({ takedown, sourceId, targetId, amount, schools, time }) {
    if (takedown === 'finalHit') this.teamLive.finalHit({ sourceId, targetId, amount, at: time });
    else this.teamLive.assist({ sourceId, targetId, amount });
    const key = sourceId + '/' + targetId;
    const row = this.takedowns.get(key) ?? { sourceId, targetId, finalHits: 0, onKills: 0, physical: 0, magic: 0, true: 0 };
    if (takedown === 'finalHit') { row.finalHits += amount; row.onKills += amount; }
    else for (const type of ['physical', 'magic', 'true']) row[type] += schools[type];
    this.takedowns.set(key, row);
    this.noteWounds(time);
  }
  readDeathRecap(type, fields, time) {
    // A recap and its local hero update can arrive in separate datagrams
    // within the same receive burst.
    if (type === this.protocol.recapOwner) {
      let owner;
      try { owner = damagePacketOwner(fields); }
      catch { this.failHotfix(); return; }
      if (!this.owner || owner !== this.owner) return;
      this.recapOwnerUpdateAt = time;
    } else {
      let recap = { duration: null };
      try { recap = this.protocol.fields.decodeDeathRecap(fields); this.noteHotfixDecoded(); }
      catch { this.failHotfix(); /* Recap unavailable for this death. */ }
      this.recapCandidate = { time, ...recap };
    }
    if (this.recapCandidate && Math.abs(this.recapCandidate.time - this.recapOwnerUpdateAt) <= RECAP_PAIR_WINDOW_MS &&
        this.recapCandidate.time >= (this.deathRecap?.time ?? -Infinity)) {
      this.deathRecap = this.recapCandidate;
    }
  }
  sample(data, requestedAt, receivedAt) {
    const game = data.gameData;
    if (!Number.isFinite(game?.gameTime)) return;
    data = { ...data, allPlayers: this.roster.apply(data.allPlayers, game.gameTime) };
    this.lastGameTime = Math.max(this.lastGameTime ?? 0, game.gameTime);
    this.anchors.push({ time: (requestedAt + receivedAt) / 2, gameTime: game.gameTime });
    if (this.anchors.length > 120) this.anchors.shift();
    this.sourceNames.updateLive(data);
    const champion = this.sourceNames.model;
    if (champion && this.readSpellNames && this.spellNamesFor !== champion) {
      this.spellNamesFor = champion;
      // Names only improve labels. Damage totals do not depend on them.
      Promise.resolve().then(() => this.readSpellNames(champion))
        .then((names) => { if (this.spellNamesFor === champion) this.sourceNames.addChampionNames(names); })
        .catch(() => {});
    }
    const active = data.activePlayer;
    if (!this.isAram && isAramGame(data.gameData)) this.isAram = true;
    this.readRosterOrder(data);
    this.readAntiHealHolders(data);
    this.gold.sample(data);
    this.penetration.sample(data);
    const rosterTeams = new Map();
    for (const player of data.allPlayers || []) {
      const model = championModelName(player);
      if (model) {
        const team = player.team === 'ORDER' ? 100 : player.team === 'CHAOS' ? 200 : null;
        // A champion picked on both sides cannot be placed by its model.
        rosterTeams.set(model.toLowerCase(), rosterTeams.has(model.toLowerCase()) && rosterTeams.get(model.toLowerCase()) !== team ? null : team);
        this.rosterModels.add(model.toLowerCase());
        if (typeof player.championName === 'string' && player.championName) {
          this.rosterNames.set(model.toLowerCase(), player.championName.slice(0, 40));
        }
      }
      if ((active?.riotId && player.riotId === active.riotId) ||
          (active?.summonerName && player.summonerName === active.summonerName)) {
        if (this.playerDead && player.isDead === false) this.respawnedAt = requestedAt;
        if (this.playerDead === false && player.isDead === true) this.ownDeaths.push(game.gameTime);
        if (typeof player.isDead === 'boolean') this.playerDead = player.isDead;
      }
    }
    if (data.gameData.gameTime >= 1 && rosterTeams.size) {
      this.rosterTeams = rosterTeams;
      this.refreshTeams();
    }
    this.refreshWoundHolders();
    this.sampleDefense(game.gameTime);
  }
  // A player list with every champion under its own name.
  rosterView(players) { return this.roster.apply(players, 0); }
  // The player's own resistances and Health, once a second.
  sampleDefense(time) {
    const own = this.owner && !this.ownerConflict ? this.penetration.resists.get(this.owner) : null;
    if (!own) return;
    const mine = this.teamLive.teams.get(this.owner);
    this.defense.aram = this.isAram;
    this.defense.setEnemies([...this.heroes].filter(([id]) => mine && this.teamLive.teams.get(id) && this.teamLive.teams.get(id) !== mine)
      .map(([id, model]) => [id, this.championRoles.get(model) ?? []]));
    this.defense.self({ time, armor: own.armor, mr: own.mr, bonusArmor: own.bonusArmor ?? 0, bonusMr: own.bonusMr ?? 0,
      maxHealth: own.maxHealth, inventory: this.penetration.inventory });
  }
  noteDefense(event, time) {
    const id = event.candidateSourceNetId;
    if (!this.teamLive.opposed(id, this.owner)) return;
    const model = this.heroes.get(id);
    if (model && !this.critHashes.has(model)) this.critHashes.set(model, critAttackHashes(model));
    const attack = this.isBasicAttack(event);
    this.defense.hit({ time, sourceId: id, spell: event.candidateHash, physical: event.schools.physical, magic: event.schools.magic, true: event.schools.true,
      mitigated: event.extraAmount, attack, crit: attack && !!this.critHashes.get(model)?.has(event.candidateHash) });
  }
  // What the player builds, shared by all advice.
  localRole() {
    if (!this.owner || this.ownerConflict || this.lastGameTime === null) return null;
    const minutes = Math.max(1, (this.lastGameTime - this.tracker.startedAt) / 60);
    const given = (this.healing.totals(this.owner).allies || 0) + (this.healing.shieldTotals(this.owner).grantedAllies || 0);
    // Champions only. Minions would hide how much of an enchanter's work is healing.
    const dealt = [...this.penetration.targets].reduce((sum, [id, hit]) => this.heroes.has(id) ? sum + hit.physical + hit.magic + hit.true : sum, 0);
    return this.steadyRole(classifyPlayer({ roles: this.championRoles.get(this.sourceNames.model?.toLowerCase()) ?? [], inventory: this.penetration.inventory,
      traits: this.penetration.catalog.itemTraits ?? {}, support: given / minutes, damage: dealt / minutes }));
  }
  // A healing tank sits on the border between two classes, and each class has
  // its own page. A purchase changes the class at once, anything else has to last.
  steadyRole(next) {
    const time = this.lastGameTime;
    const build = this.penetration.buildKey;
    const held = this.heldRole;
    if (!held || !held.role.role || build !== held.build || time < held.at || next.role === held.role.role) {
      this.heldRole = { role: next, build, at: time, waiting: null };
      return next;
    }
    held.at = time;
    if (held.waiting?.role !== next.role) held.waiting = { role: next.role, since: time };
    if (time - held.waiting.since < ROLE_HOLD_SECONDS) return held.role;
    this.heldRole = { role: next, build, at: time, waiting: null };
    return next;
  }
  poll({ final = false } = {}) {
    if (!this.wire) return;
    const handle = (packet, time) => {
      const ipLength = (packet[0] & 15) * 4;
      if (ipLength < 20 || ipLength + 8 > packet.length || packet[0] >>> 4 !== 4 || packet[9] !== 17 ||
          packet.readUInt16BE(2) !== packet.length || packet.readUInt16BE(6) & 0x3fff ||
          packet.readUInt16BE(ipLength + 4) !== packet.length - ipLength) return;
      const fromServer = packet.subarray(12, 16).equals(this.server) && packet.readUInt16BE(ipLength) === this.serverPort;
      const toServer = packet.subarray(16, 20).equals(this.server) && packet.readUInt16BE(ipLength + 2) === this.serverPort;
      if (fromServer === toServer) return;
      const port = packet.readUInt16BE(ipLength + (fromServer ? 2 : 0));
      this.firstPacketAt ??= time;
      if (fromServer) this.lastServerPacketAt = time;
      this.wire.push(packet.subarray(ipLength + 8), fromServer ? 'in' : 'out', port, time);
    };
    for (let pass = 0; pass < (final ? this.maxReadPasses : 1); pass++) {
      const offset = this.reader.offset;
      this.reader.read(handle);
      if (!this.reader.remaining || offset === this.reader.offset) break;
    }
    this.checkHotfixHealth();
    if (this.protocolError) throw new Error(this.protocolError);
    if (!this.owner || this.ownerConflict || !this.anchors.length) return;
    if (this.tracker.gameId === null && this.firstPacketAt != null) {
      const startedAt = Math.max(0, this.gameTimeAt(this.firstPacketAt, Infinity) ?? 0);
      this.tracker.reset({ gameId: 'live', startedAt });
    }
    this.inferHeroes();
    const deferred = [];
    for (const event of this.pending) {
      const incoming = event.statDirection === 'incoming';
      const localId = incoming ? event.candidateTargetNetId : event.candidateSourceNetId;
      if (localId !== this.owner) continue;
      if (!final && event.time > this.anchors.at(-1).time) { deferred.push(event); continue; }
      const time = this.gameTimeAt(event.time, 5000);
      if (time === null || time < 0) { this.clockLoss = true; continue; }
      try {
        if (incoming) this.noteDefense(event, time);
        else if (this.teamLive.opposed(event.candidateTargetNetId, this.owner)) this.defense.fighting(time);
        const ability = incoming ? null : sourceKey(event);
        // What the hit was, and what Armor, Magic Resist and shields took off it.
        const group = incoming ? null : this.penetrationGroup(event, ability);
        const added = this.tracker.add({ id: event.id, time: Math.max(this.tracker.lastTime, time), amount: event.candidateAmount,
          packetTime: event.time, incoming, sourceId: String(event.candidateSourceNetId), schools: event.schools,
          targetKind: 'unclassified', targetId: event.candidateTargetNetId,
          ability, ...(group && { group }), ...(event.extraAmount > 0 && { mitigated: event.extraAmount }),
          ...(incoming && this.isBasicAttack(event) && { attack: true }) });
        if (added && !incoming) {
          this.penetration.recordHit({ targetId: event.candidateTargetNetId, schools: event.schools, extraAmount: event.extraAmount,
            group, item: this.penetrationItem(ability),
            context: event.target && { ...event.target, time } });
        }
      } catch { this.clockLoss = true; }
    }
    this.pending = deferred;
  }
  // League's item data names the Wounds and Shield Reaver items. Without it, built-in lists are used.
  setAntiHealItems(ids) {
    this.antiHealItems = Array.isArray(ids) && ids.length ? new Set(ids) : null;
  }
  setAntiShieldItems(ids) {
    this.antiShieldItems = Array.isArray(ids) && ids.length ? new Set(ids) : null;
  }
  setPenCatalog(catalog) {
    this.penetration.setCatalog(catalog);
  }
  setDefenseCatalog(catalog) {
    this.defense.setCatalog(catalog);
  }
  // League's champion list: model name to classes, main one first.
  setChampionRoles(roles) {
    if (roles instanceof Map) this.championRoles = roles;
  }
  // Stat blocks from the spectator feed, for what the enemy team deals.
  setTeamDamage(heroes) {
    const mine = this.teamLive.teams.get(this.owner);
    if (!mine) return;
    this.defense.teamSplit([...heroes.values()].filter((hero) => hero.team !== mine && hero.damageToChampions).map((hero) => hero.damageToChampions));
  }
  setItemPrices(prices) {
    this.gold.setItemPrices(prices);
  }
  // Players who already apply Wounds or shield reduction, from every player's current items.
  readAntiHealHolders(data) {
    const active = data.activePlayer;
    const players = data.allPlayers || [];
    const me = players.find((player) => (active?.riotId && player.riotId === active.riotId) ||
      (active?.summonerName && player.summonerName === active.summonerName));
    if (!me || players.length > 20) return;
    const holders = [];
    const shieldHolders = [];
    for (const player of players) {
      if (typeof player.championName !== 'string') continue;
      const items = Array.isArray(player.items) ? player.items : [];
      const side = player.team === me.team ? 'ally' : 'enemy';
      const you = player === me;
      const name = player.championName.slice(0, 40);
      const woundItems = items.filter((entry) => isAntiHealItem(entry?.itemID, this.antiHealItems));
      const wounds = woundItems[0];
      if (wounds) {
        const reflect = woundItems.every((entry) => REFLECT_WOUND_ITEMS.has(entry.itemID >= 100000 ? entry.itemID % 10000 : entry.itemID));
        holders.push({ name, item: String(wounds.displayName || `Item ${wounds.itemID}`).slice(0, 80), side, you, reflect });
      }
      const antiShield = items.find((entry) => isAntiShieldItem(entry?.itemID, this.antiShieldItems));
      if (antiShield) {
        shieldHolders.push({ name, item: String(antiShield.displayName || `Item ${antiShield.itemID}`).slice(0, 80), side, you });
      }
    }
    this.antiHealHolders = holders;
    this.antiShieldHolders = shieldHolders;
  }
  // League lists the local player first at game time 0. From then on the
  // roster order matches the hero object IDs, which are consecutive.
  readRosterOrder(data) {
    const players = data.allPlayers || [];
    if (!(data.gameData?.gameTime >= 1) || !players.length || players.length > 20) return;
    const active = data.activePlayer;
    const me = players.findIndex((player) => (active?.riotId && player.riotId === active.riotId) ||
      (active?.summonerName && player.summonerName === active.summonerName));
    const models = players.map((player) => championModelName(player)?.toLowerCase() || null);
    const named = models.filter(Boolean);
    // Viego's possession briefly repeats another champion's name.
    if (me < 0 || !models[me]) return;
    if (this.rosterOrder && new Set(named).size !== named.length &&
        models.some((model, i) => this.rosterOrder.models[i] && model !== this.rosterOrder.models[i])) return;
    const teams = players.map(player => player.team === 'ORDER' ? 100 : player.team === 'CHAOS' ? 200 : null);
    this.rosterOrder = { models, me, teams };
    this.verifyOwner();
    this.inferHeroes();
  }
  // Identifies champions without the opening spawn messages, so a recording
  // started mid-game can still split champion damage and name attackers.
  inferHeroes() {
    if (!this.owner || !this.rosterOrder) return;
    const base = this.owner - this.rosterOrder.me;
    if (base < 0x40000001) return;
    const inferred = new Map();
    this.rosterOrder.models.forEach((model, index) => { if (model) inferred.set(base + index, model); });
    if ([...inferred].every(([id, model]) => this.inferredHeroes.get(id) === model) && inferred.size === this.inferredHeroes.size) return;
    this.inferredHeroes = inferred;
    this.refreshHeroes();
  }
  // Spawn messages win. The roster fills gaps only when it agrees with them.
  refreshHeroes() {
    const agrees = [...this.heroModels].every(([id, model]) => !this.inferredHeroes.has(id) || this.inferredHeroes.get(id) === model);
    this.heroes = agrees && this.inferredHeroes.size ? new Map([...this.inferredHeroes, ...this.heroModels]) : this.heroModels;
    this.refreshTeams();
  }
  get heroesInferred() {
    return this.heroes !== this.heroModels && [...this.inferredHeroes.keys()].some((id) => !this.heroModels.has(id));
  }
  // Every champion object is known, so other targets are not champions.
  get heroesKnown() {
    const champions = [...this.heroes.values()].filter((model) => this.rosterModels.has(model)).length;
    const roster = this.rosterOrder?.models.filter(Boolean).length;
    return roster ? champions >= roster : champions > 0 && !this.heroSpawnLoss;
  }
  // Champions are named from hero spawns or the Live Client roster. Practice
  // dummies get their own row and every other attacker or target shares one.
  nameParties(parties, unknownName) {
    const named = [];
    const grouped = new Map();
    for (const party of parties) {
      const model = party.kind === 'champion' ? this.heroes.get(Number(party.id)) : null;
      if (model) {
        named.push({ ...party, name: this.rosterNames.get(model) || model });
        continue;
      }
      const kind = party.kind === 'dummy' ? 'dummy' : 'other';
      let row = grouped.get(kind);
      if (!row) {
        row = { id: kind, kind, amount: 0, hits: 0, attack: 0, types: Object.fromEntries(Object.keys(party.types).map((type) => [type, 0])),
          name: kind === 'dummy' ? 'Practice dummies' : this.heroesKnown ? 'Minions, turrets & monsters' : unknownName };
        grouped.set(kind, row);
      }
      row.amount += party.amount;
      // Turrets and minions come without a hit count in a Death Recap.
      row.hits += party.hits || 0;
      row.attack += party.attack || 0;
      for (const [type, value] of Object.entries(party.types)) row.types[type] += value;
    }
    return [...named, ...grouped.values()];
  }
  gameTimeAt(time, limit) {
    let nearest = null;
    let distance = limit;
    for (const anchor of this.anchors) {
      if (Math.abs(anchor.time - time) >= distance) continue;
      nearest = anchor;
      distance = Math.abs(anchor.time - time);
    }
    return nearest ? nearest.gameTime + (time - nearest.time) / 1000 : null;
  }
  snapshot(target = 'all') {
    const view = this.meterSnapshot(target);
    const build = this.localRole();
    const healing = this.healingSnapshot(view.incoming?.total, view.incoming?.attackers, build?.role);
    const enemyHealing = healing?.players?.length
      ? new Map(healing.players
          .filter((player) => player.side === 'enemy')
          .map((player) => [player.name, {
            total: player.total,
            received: player.received,
            taken: player.taken,
            combatTotal: player.combatTotal,
            combatReceived: player.combatReceived,
            combatTaken: player.combatTaken
          }]))
      : null;
    const penetration = this.penetrationSnapshot({
      antiHealRecommended: !!healing?.antiHeal?.recommended,
      antiShieldRecommended: !!healing?.antiShield?.recommended,
      antiShieldForTeammate: !!healing?.antiShield?.forTeammate,
      enemyHealing,
      role: build?.role ?? null
    });
    const defense = this.defenseSnapshot(build);
    // The cheap anti-heal part goes first, so the big item also needs its price after that.
    const part = healing?.antiHeal?.recommended ? healing.antiHeal.pick?.part : null;
    for (const card of [penetration, defense]) {
      const buy = card?.advice?.buy;
      if (part && buy?.id && buy.id !== part) card.advice = { ...card.advice, buy: { ...buy, after: { id: part, gold: this.goldAfter(part, buy.id) } } };
    }
    return { ...view, ...(build?.role && { build: { role: build.role, share: build.share } }), ...(healing && { healing }),
      ...(penetration && { penetration }), ...(defense && { defense }) };
  }
  goldAfter(first, id) {
    const items = this.defense.catalog?.byId;
    return goldAfter((item) => items?.get(item) ?? (this.penetration.catalog.damageItems ?? DEFAULT_DAMAGE_ITEMS)[item], this.penetration.inventory || [], first, id);
  }
  // On the Rift, jungle camps, the pet and the base would make healing items
  // look too good, so only healing in fights counts there. ARAM is one long
  // fight. Over 419 recorded deaths the rule made its picks no better.
  noteSustain({ amount, time }) {
    if (this.isAram || this.healing.inChampionCombat(this.owner, time)) this.defense.sustain(amount);
  }
  // Your own heals keep the spell or item behind them, a teammate's heal keeps the teammate.
  healKey({ sourceId, cause }) {
    if (sourceId !== this.owner) return `from:${sourceId}`;
    if (cause?.kind === LIFESTEAL_KIND) return 'lifesteal';
    // A rune names itself as the origin. The other fields hold what set it off.
    if (cause?.effect === RUNE_ORIGIN) return `rune:${cause.script}`;
    if (cause?.root === NO_SPELL && !cause.script && !cause.effect) return 'unnamed';
    if (cause?.root === ROD_OF_AGES && cause.script === CATALYST) cause = { ...cause, script: ROD_OF_AGES };
    if (MAP_HEALS.has(cause?.root)) return `map:${cause.root}`;
    return `own:${((cause?.root || cause?.effect) >>> 0).toString(16)}:${(cause?.script >>> 0).toString(16)}:${(cause?.effect >>> 0).toString(16)}`;
  }
  healSources() {
    const merged = new Map();
    for (const [key, amount] of this.ownHeals) {
      const [kind, ...rest] = key.split(':');
      const healer = kind === 'from' ? this.heroes.get(Number(rest[0])) : null;
      const label = kind === 'lifesteal' ? { group: 'attack', name: 'Lifesteal and omnivamp' } : kind === 'map' ? { group: 'other', name: MAP_HEALS.get(Number(rest[0])) }
        : kind === 'rune' ? { group: 'rune', name: RUNE_HEALS.get(Number(rest[0])) ?? 'Runes' } : kind === 'unnamed' ? (this.sourceNames.gameMode === 'KIWI' ? { group: 'augment', name: 'Slime Time' } : { group: 'other', name: 'Other' })
        : kind === 'own' ? this.sourceNames.label(rest.join(':'))
          : healer ? { group: 'ally', name: this.rosterNames.get(healer) || healer } : { group: 'other', name: 'Map and other units' };
      const id = `${label.group}:${label.name}`;
      const row = merged.get(id);
      if (row) row.amount += amount;
      else merged.set(id, { group: label.group, name: label.name, ...(label.slot && { slot: label.slot }), ...(label.id && { id: label.id }), amount });
    }
    return [...merged.values()].sort((a, b) => b.amount - a.amount).slice(0, MAX_HEAL_SOURCES);
  }
  // What a tank or bruiser should buy to last longer.
  defenseSnapshot(build) {
    if (this.protocolError || this.ownerConflict || !build?.front) return null;
    const snap = this.defense.snapshot({ role: build.role, time: this.lastGameTime, full: this.penetration.localFull });
    if (!snap) return null;
    // The tracker has already waited before it changed the call or the item,
    // so those pass at once. Only small steps of the numbers wait here, for
    // the line and the rows under it together.
    const { best, second, units, items } = snap;
    // The early headline doesn't name what is about even, so that must not count as a change.
    const key = [this.penetration.buildKey, snap.state, snap.state === 'early' ? '' : snap.even, items[0]?.id].join('|');
    const { rows, ...advice } = this.defenseHold.settle(this.lastGameTime, { ...snap.advice, rows: { best, second, units, items } }, key);
    return { ...snap, ...rows, advice };
  }
  // How the player's damage to each enemy champion, and theirs to the player,
  // splits into basic attacks, abilities and the rest. For the item optimizer.
  combatProfile() {
    if (this.protocolError || this.ownerConflict || !this.owner || this.lastGameTime === null || this.tracker.gameId === null) return null;
    const myTeam = this.teamLive.teams.get(this.owner);
    const champions = new Map();
    for (const [id, model] of this.heroes) {
      if (id === this.owner || !this.rosterModels.has(model)) continue;
      const team = this.teamLive.teams.get(id);
      if (myTeam && team && team === myTeam) continue;
      champions.set(id, this.rosterNames.get(model) || model);
    }
    const labels = new Map();
    const labelOf = ({ ability, group }) => {
      const key = `${group}|${ability}`;
      let label = labels.get(key);
      if (!label) {
        const named = ability ? this.sourceNames.label(ability) : { group: 'other' };
        labels.set(key, label = { group: group ?? named.group, slot: named.slot, id: named.id });
      }
      return label;
    };
    return summarizeCombat(this.tracker.events, { ownerId: this.owner, champions, labelOf, deaths: this.ownDeaths,
      now: Math.max(this.lastGameTime, this.tracker.lastTime) });
  }
  // What teammates have and whom they fight, for the item optimizer. `heroes`
  // are the spectator feed's stat blocks, which know damage types.
  teammates(heroes = null) {
    if (this.protocolError || this.ownerConflict || !this.owner || this.lastGameTime === null) return [];
    const team = this.teamLive.teams.get(this.owner);
    if (!team) return [];
    const nameOf = (id) => { const model = this.heroes.get(id); return model && this.rosterModels.has(model) ? this.rosterNames.get(model) || model : null; };
    const names = new Map();
    const allies = [];
    for (const id of this.heroes.keys()) {
      const name = nameOf(id);
      const side = this.teamLive.teams.get(id);
      if (!name || !side || id === this.owner) continue;
      if (side === team) allies.push({ id, name }); else names.set(id, name);
    }
    const now = this.teamLive.events.at(-1)?.time ?? this.lastGameTime;
    return allies.map(({ id, name }) => ({ name, sheet: this.sheets.get(id) ?? null,
      combat: summarizeTeammate(this.teamLive.events, { id, names, now, dealtSplit: heroes?.get(id)?.damageToChampions, takenSplit: heroes?.get(id)?.damageTaken }) }));
  }
  // Every champion's healing, shield absorption, and health lost since the recording began.
  healingSnapshot(ownTaken, attackers = [], role = null) {
    if (this.protocolError || (!this.healing.events && !this.healing.shieldEvents)) return null;
    const myTeam = this.ownerConflict ? undefined : this.teamLive.teams.get(this.owner);
    // How much of each enemy's damage on you is basic attacks, which is what Thornmail needs.
    const attackShares = new Map(attackers.filter((entry) => entry.kind === 'champion' && entry.amount >= 500)
      .map((entry) => [entry.name, (entry.attack || 0) / entry.amount]));
    const players = [];
    let enemyPhys = 0;
    let enemyTotal = 0;
    for (const [id, model] of this.heroes) {
      if (!this.rosterModels.has(model)) continue;
      const team = this.teamLive.teams.get(id);
      const side = myTeam && team ? (team === myTeam ? 'ally' : 'enemy') : 'unknown';
      const you = !!myTeam && id === this.owner;
      const totals = this.healing.totals(id);
      const shields = this.healing.shieldTotals(id);
      if (you && Number.isFinite(ownTaken) && ownTaken > 0) totals.taken = ownTaken;
      if (side === 'enemy') {
        const hit = this.penetration.targets.get(id);
        if (hit) {
          enemyPhys += hit.physical;
          enemyTotal += hit.physical + hit.magic + hit.true;
        }
      }
      players.push({ name: this.rosterNames.get(model) || model,
        side, you, ...totals,
        ...(side === 'enemy' && attackShares.has(this.rosterNames.get(model) || model) && { attackShare: attackShares.get(this.rosterNames.get(model) || model) }),
        shieldAbsorbed: shields.absorbed,
        shieldGranted: shields.granted,
        shieldSelf: shields.grantedSelf,
        shieldAllies: shields.grantedAllies,
        shieldReceived: shields.received });
    }
    if (!players.length) return null;
    const firstPacket = this.firstPacketAt == null ? null : this.gameTimeAt(this.firstPacketAt, Infinity);
    const startedAt = Math.max(0, this.tracker.gameId !== null ? this.tracker.startedAt : firstPacket ?? 0);
    const duration = this.lastGameTime === null ? null : Math.max(0, this.lastGameTime - startedAt);
    const localPhysicalShare = enemyTotal >= 300 ? enemyPhys / enemyTotal : null;
    const antiHeal = antiHealAdvice(players, this.antiHealHolders, { flagged: this.flaggedHealers, ownDamage: enemyTotal,
      thornsMissed: this.thornsMissed ?? null, thornsOpen: this.thornsOpen });
    this.flaggedHealers = new Set(antiHeal.healers.map((healer) => healer.name));
    this.thornsMissed = antiHeal.thorns?.missed ?? null;
    this.thornsOpen = !!antiHeal.thornsOnly;
    const mine = antiHeal.owners.some((owner) => owner.you);
    // A teammate already applies Wounds. Yours can still be worth its gold, counted from their purchase on.
    const second = !antiHeal.recommended && antiHeal.healers.length > 0 && antiHeal.owners.length > 0 && !mine;
    if (antiHeal.recommended || second) {
      const since = this.healing.woundsSince;
      const own = second ? { stop: stoppable(players.filter((player) => player.side === 'enemy'), 'couldSince'),
        damage: this.tracker.events.reduce((sum, hit) => sum + (!hit.incoming && hit.packetTime > since && this.teamLive.opposed(hit.targetId, this.owner) ? hit.amount : 0), 0) } : antiHeal.own;
      let pick = fitThorns(this.penetration.woundsPick({ stop: own?.stop, physicalShare: localPhysicalShare, last: this.lastWoundsPart, role }), antiHeal.thorns?.missed);
      this.lastWoundsPart = pick?.answer ?? null;
      // Your own Thornmail is there already, so only another kind of item can add to it.
      if (mine && pick?.line === 'thorns') pick = null;
      if (pick) antiHeal.full = this.penetration.localFull;
      if (second) {
        const extra = pick && pick.fit !== 'poor' ? judgeSecondWounds(own, pick.line, this.secondShown) : null;
        if (extra) antiHeal.asSecond = { ...extra, pick };
      } else if (pick) {
        antiHeal.pick = pick;
        if (antiHeal.own) Object.assign(antiHeal.own, judgeOwnWounds(antiHeal.own, pick.line, this.woundsRare));
      }
      if (!second) this.woundsRare = !!antiHeal.own?.rare;
    }
    this.secondShown = !!antiHeal.asSecond;
    const sources = this.healSources();
    const antiShield = antiShieldAdvice(players, this.antiShieldHolders, {
      aram: this.isAram,
      localPhysicalShare,
      localMelee: this.penetration.localMelee,
      localCritBuilder: this.penetration.localCritBuilder,
      localKind: this.penetration.localKind(localPhysicalShare, role),
      last: this.lastAntiShield
    });
    this.lastAntiShield = antiShield;
    return { players, ...(sources.length && { sources }), startedAt, duration, partial: startedAt > 0, aram: this.isAram,
      gaps: this.clockLoss || this.teamLiveLoss > 0 || (this.wire?.stats.missing || 0) > 0 || (this.wire?.stats.fragmentLoss || 0) > 0,
      antiHeal,
      antiShield };
  }
  // Live enemy resistances and penetration value for the local player's damage split.
  penetrationSnapshot({
    antiHealRecommended = false,
    antiShieldRecommended = false,
    antiShieldForTeammate = false,
    enemyHealing = null,
    role = null
  } = {}) {
    if (this.protocolError || this.ownerConflict || !this.owner) return null;
    const myTeam = this.teamLive.teams.get(this.owner);
    if (!myTeam) return null;
    const enemies = [];
    for (const [id, model] of this.heroes) {
      if (!this.rosterModels.has(model)) continue;
      const team = this.teamLive.teams.get(id);
      if (!team || team === myTeam) continue;
      enemies.push({ id, name: this.rosterNames.get(model) || model });
    }
    if (!enemies.length) return null;
    const snap = this.penetration.snapshot({
      enemies,
      gameTime: this.lastGameTime,
      antiHealRecommended,
      antiShieldRecommended,
      antiShieldForTeammate,
      enemyHealing,
      role
    });
    if (!snap) return null;
    snap.advice = this.penetrationHold.settle(this.lastGameTime, snap.advice, this.penetration.buildKey);
    return { ...snap,
      gaps: this.clockLoss || this.teamLiveLoss > 0 || (this.wire?.stats.missing || 0) > 0 || (this.wire?.stats.fragmentLoss || 0) > 0 };
  }
  meterSnapshot(target) {
    if (this.protocolError) return { detail: this.protocolError };
    if (this.ownerConflict) return { detail: 'Multiple local player IDs were observed. Damage totals are unavailable.' };
    if (!this.wire?.stats.checked) return { detail: 'Waiting for verified game packets.' };
    if (!this.owner || this.lastGameTime === null || this.tracker.gameId === null) return { detail: 'Waiting for the player ID. Move or attack in game.' };
    const now = Math.max(this.lastGameTime, this.tracker.lastTime);
    const targetKinds = new Map();
    for (const [id, model] of this.heroes) {
      if (model === 'practicetool_targetdummy') targetKinds.set(id, 'dummy');
      else if (this.rosterModels.has(model)) targetKinds.set(id, 'champion');
    }
    const previousDeath = this.playerDead && this.deathRecap?.time < this.respawnedAt;
    const deathRecap = !previousDeath && this.deathRecap?.duration != null ? this.deathRecap : undefined;
    const meter = this.tracker.snapshot({ sourceId: String(this.owner), now, target, targetKinds, deathRecap,
      nextFightAfter: this.playerDead ? Infinity : this.respawnedAt, estimateRecap: true,
      fightTarget: 'champion', fightMarkers: this.fightMarkers, fightCasts: this.fightCasts });
    const targetCoverageIncomplete = !this.heroesKnown && (meter.unclassifiedHits > 0 || this.heroSpawnLoss);
    const incoming = { ...meter.incoming, attackers: this.nameParties(meter.incoming.attackers, 'Unidentified attackers') };
    const dealt = { ...meter.dealt, targets: this.nameParties(meter.dealt.targets, 'Unidentified targets') };
    delete meter.incoming;
    delete meter.dealt;
    const before = this.beforeRecording?.[target];
    if (!before && target === 'champion' && !meter.total.hits && !meter.deathRecap && !meter.fights.length) {
      if (!meter.observedHits) return { detail: 'Waiting for decoded damage before showing champion totals.', incoming, dealt };
      if (targetCoverageIncomplete) return { detail: 'Champion damage is unavailable because hit targets are unidentified. Select All targets to see captured damage.', incoming, dealt };
    }
    const fights = meter.fights.slice(-10);
    for (const summary of [meter.total, meter.deathRecap, ...fights]) {
      if (!summary) continue;
      summary.sources = labelSources(summary.sources, this.sourceNames);
      if (summary.taken) summary.taken.attackers = this.nameParties(summary.taken.attackers, 'Unidentified attackers');
    }
    if (before) {
      const total = meter.total;
      total.beforeRecording = before.total;
      total.total += before.total;
      for (const school of ['physical', 'magic', 'true']) total.types[school] += before[school];
      total.duration = now;
      total.dps = total.total / now;
    }
    return { incoming, dealt, meter: { ...meter, fights, targetScope: target === 'champion' ? 'Champions' : 'All observed targets',
      // Rejected datagrams were connection handshakes and the final goodbye in
      // every recording. A lost game datagram shows up as a missing sequence.
      gaps: (target === 'champion' && targetCoverageIncomplete) || this.clockLoss ||
        this.wire.stats.missing > 0 || this.wire.stats.fragmentLoss > 0,
      heroesInferred: this.heroesInferred, missed: this.wire.stats.missing } };
  }
}
