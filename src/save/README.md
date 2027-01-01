# Saves

- `playerData.ts`: the `vpg-saves` IndexedDB database. One record per saved wrestler, arena or draft, plus the imported images.
- `legacySaves.ts`: reads saves from before the database, once.
- `arenaStore.ts`, `characterStore.ts`, `creator2Saves.ts`, `imageStore.ts`: what each feature stores there, with its own validation.
- `storage.ts`: small JSON preferences in localStorage (controls, audio, Test Room).

Never drop a record that fails validation: skip it and leave it stored. `.vpg` packs and backups are planned here.
