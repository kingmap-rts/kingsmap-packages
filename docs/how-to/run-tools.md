# Run the balance and QA tools (`kingsmap-tools`)

`@kingmap-rts/kingsmap-tools` is private and not published: headless bot matches, maps of seeds,
match statistics export, a network soak test.

```bash
yarn build                                                     # tools run on the built core
yarn workspace @kingmap-rts/kingsmap-tools sim doctrines 14 2100 out/doctrines.jsonl
yarn workspace @kingmap-rts/kingsmap-tools one 42 1500            # one quick bot match
yarn workspace @kingmap-rts/kingsmap-tools cmap 7                 # map of a seed → out/cmap7.svg
yarn workspace @kingmap-rts/kingsmap-tools stats:export ../kingsmap-data/stats out/stats
yarn workspace @kingmap-rts/kingsmap-tools net:soak ws://localhost:8787/ws 6 900   # needs a running backend
python3 packages/kingsmap-tools/src/sim/an_ai.py out/ai_old.jsonl out/ai_new.jsonl
```

Outputs go to `packages/kingsmap-tools/out/` (gitignored).
