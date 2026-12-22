import fs from 'node:fs';
import path from 'node:path';

// Champion portraits and item icons for Live Stats. They come from the League
// client on this computer and are kept on disk, so saved games still show them
// while League is closed. Nothing is bundled with the app.
const CHAMPION_ICON = /^\/lol-game-data\/assets\/v1\/champion-icons\/\d{1,6}\.png$/i;
const ITEM_ICON = /^\/lol-game-data\/assets\/[\w./-]+\.png$/i;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const MAX_ICON_BYTES = 256 * 1024;
const MAX_REQUEST = 60;
const RETRY_MS = 15_000;
const REREAD_MS = 10 * 60_000;
const REFRESH_MS = 30 * 24 * 60 * 60_000;

const dataUrl = (bytes) => `data:image/png;base64,${bytes.toString('base64')}`;
const isPng = (bytes) => Buffer.isBuffer(bytes) && bytes.length > 8 && bytes.length <= MAX_ICON_BYTES && bytes.subarray(0, 4).equals(PNG);

export class LiveIcons {
  constructor({ directory, readChampions, readItems, readAsset, now = Date.now }) {
    this.directory = directory;
    this.readChampions = readChampions;
    this.readItems = readItems;
    this.readAsset = readAsset;
    this.now = now;
    this.loaded = new Map();
    this.retryAt = new Map();
    this.rereadAt = new Map();
    this.lists = {};
  }
  // Names and paths, from the client when it runs and from the last copy otherwise.
  async list(kind) {
    if (this.lists[kind]) return this.lists[kind];
    const file = path.join(this.directory, `${kind}.json`);
    let entries = null;
    if (!(this.now() < (this.retryAt.get(kind) || 0))) {
      try {
        const data = await (kind === 'champions' ? this.readChampions() : this.readItems());
        entries = Array.isArray(data) ? data.flatMap((entry) => {
          const icon = kind === 'champions' ? entry?.squarePortraitPath : entry?.iconPath;
          const key = kind === 'champions' ? entry?.name : entry?.id;
          const pattern = kind === 'champions' ? CHAMPION_ICON : ITEM_ICON;
          return key && entry.id > 0 && typeof icon === 'string' && pattern.test(icon) && !icon.includes('..')
            ? [[String(key), Number(entry.id), icon]] : [];
        }) : null;
      } catch { /* The client is closed. Use the saved list. */ }
      if (entries?.length) {
        // Some modes list a champion again under a higher ID with other art. The lowest ID is the normal one.
        entries.sort((one, two) => two[1] - one[1]);
        this.lists[kind] = new Map(entries.map(([key, id, icon]) => [key, { id, icon }]));
        try {
          fs.mkdirSync(this.directory, { recursive: true });
          fs.writeFileSync(file, JSON.stringify(entries));
        } catch { /* Only needed while League is closed. */ }
        return this.lists[kind];
      }
      this.retryAt.set(kind, this.now() + RETRY_MS);
    }
    try { return new Map(JSON.parse(fs.readFileSync(file, 'utf8')).map(([key, id, icon]) => [key, { id, icon }])); }
    catch { return new Map(); }
  }
  // A patch can add champions and items while the app stays open.
  async listWith(kind, keys) {
    const list = await this.list(kind);
    if (!this.lists[kind] || keys.every((key) => list.has(key)) || this.now() < (this.rereadAt.get(kind) || 0)) return list;
    this.rereadAt.set(kind, this.now() + REREAD_MS);
    delete this.lists[kind];
    const next = await this.list(kind);
    this.lists[kind] ??= list;
    return next.size ? next : list;
  }
  async icon(kind, entry) {
    const name = `${kind}-${entry.id}`;
    if (this.loaded.has(name)) return this.loaded.get(name);
    const file = path.join(this.directory, `${name}.png`);
    let saved = null;
    try {
      const { mtimeMs } = fs.statSync(file);
      const bytes = fs.readFileSync(file);
      if (isPng(bytes)) saved = { url: dataUrl(bytes), fresh: this.now() - mtimeMs < REFRESH_MS };
    } catch { /* Not saved yet. */ }
    if (!saved?.fresh && !(this.now() < (this.retryAt.get(name) || 0))) {
      try {
        const bytes = await this.readAsset(entry.icon);
        if (isPng(bytes)) {
          saved = { url: dataUrl(bytes), fresh: true };
          try { fs.mkdirSync(this.directory, { recursive: true }); fs.writeFileSync(file, bytes); } catch { /* Shown from memory. */ }
        }
      } catch { this.retryAt.set(name, this.now() + RETRY_MS); }
    }
    if (saved) this.loaded.set(name, saved.url);
    return saved?.url ?? null;
  }
  // { champions: [names], items: [ids] } to { champions: { name: url }, items: { id: url } }.
  async lookup({ champions = [], items = [] } = {}) {
    const wanted = {
      champions: [...new Set((Array.isArray(champions) ? champions : []).filter((name) => typeof name === 'string' && name.length <= 60))],
      items: [...new Set((Array.isArray(items) ? items : []).filter((id) => Number.isSafeInteger(id) && id > 0).map(String))]
    };
    const result = { champions: {}, items: {} };
    for (const kind of ['champions', 'items']) {
      if (!wanted[kind].length) continue;
      const list = await this.listWith(kind, wanted[kind]);
      await Promise.all(wanted[kind].slice(0, MAX_REQUEST).map(async (key) => {
        const entry = list.get(key);
        const url = entry ? await this.icon(kind === 'champions' ? 'champion' : 'item', entry) : null;
        if (url) result[kind][key] = url;
      }));
    }
    return result;
  }
}
