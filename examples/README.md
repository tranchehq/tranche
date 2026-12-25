# Examples

Reports from Tranche for public pull requests, unedited unless noted. We aren't affiliated with these projects, and nothing was posted to them.

| Pull request | Size | Result |
| --- | --- | --- |
| [Cloudflare: support client-rendered Angular apps](workers-sdk-17742.md) | +596 -52, 16 files | 5 pieces, largest 452 lines |
| [Next.js: move Rust CI jobs to Vercel CI](next.js-103620.md) | +494 -251, 7 files | 4 pieces, largest 242 lines |

## After another push

[The same Cloudflare PR, looked at a second time](workers-sdk-17742-second-look.md). For this demo, every piece of an earlier version was marked approved without a real review, then Tranche ran on the final version. 3 of 6 pieces are still approved, 2 need a second check, and 1 has 9 lines to read. We changed the link and the reviewer's name in this report. This was a separate run, so its pieces differ from the first report.

## Notes

The largest Cloudflare piece is still over the 300-line target. More than half of it is one edit to a test file, which Tranche can't divide.

Splits and review levels can vary between runs, because Claude proposes them. The branches named in the reports are only created on the machine that runs Tranche.
