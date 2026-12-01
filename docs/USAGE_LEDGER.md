# Local usage ledger

The usage overview measures model usage observed by this Desktop profile. It is
not a count of the conversations currently on disk, nor a provider invoice.

- New runtime usage is recorded independently before the corresponding
  conversation write. Identity is derived from the owning session and its
  finalized usage entry. Repeating the same entry cannot add its tokens again.
  A cancelled or failed response with reported tokens still counts.
- Import, copy and archive do not create usage; deleting a conversation leaves
  its recorded usage and estimates in place. Continuing an imported conversation
  records only the new requests. Session counts denote usage-bearing root
  conversations, not the current sidebar inventory.
- On upgrade, the admin worker migrates attributable history from the managed
  session directory once, under its original timestamps, without the old
  overview scan's entry budget. Imported history is excluded. A legacy fork
  that cannot prove ownership is not attributed to the copy. Deleted
  pre-upgrade history is not generally recoverable. Missing or ambiguous
  information is not converted into known zero usage.
- The overview queries the last 365 local dates from an indexed SQLite range.
  It does not rescan transcripts after migration. Temporary SQLite write
  failures can be recovered from separate minimal pending facts. Neither store
  contains conversation text, workspace paths, credentials or raw responses.
- Official estimates and side-question usage retain their separate formats;
  estimates are only present where an estimate was actually captured. Importing
  a conversation is not a usage backup/restore operation. There is no separate
  usage backup, restore or reset command in this change.

With a staged v018 runtime, run `node scripts/verify-usage-ledger.mjs` and
`node scripts/verify-usage-overview-real.mjs` from `Desktop/` to verify the
storage and Electron paths in disposable profiles.
