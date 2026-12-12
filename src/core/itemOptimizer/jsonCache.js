import fs from 'node:fs';
import path from 'node:path';

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

// Small JSON files on disk, so the page still has data when a site is down.
export class JsonCache {
  constructor(directory) {
    this.directory = directory;
  }
  file(name) {
    if (!SAFE_NAME.test(name)) throw new Error('Invalid cache name');
    return path.join(this.directory, `${name}.json`);
  }
  read(name) {
    try { return JSON.parse(fs.readFileSync(this.file(name), 'utf8')); }
    catch { return null; }
  }
  write(name, value) {
    try {
      fs.mkdirSync(this.directory, { recursive: true });
      const file = this.file(name);
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(value));
      fs.renameSync(temporary, file);
    } catch { /* The cache is optional; the fresh answer is still returned. */ }
  }
}
