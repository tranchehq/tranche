# Examples

Reports exactly as Tranche wrote them, for public pull requests. We aren't affiliated with these projects, and nothing was posted to them.

| Pull request | Size | Result |
| --- | --- | --- |
| [Cloudflare: support client-rendered Angular apps](workers-sdk-17742.md) | +596 -52, 16 files | 5 pieces, largest 452 lines |
| [Next.js: move Rust CI jobs to Vercel CI](next.js-103620.md) | +494 -251, 7 files | 4 pieces, largest 242 lines |

The largest Cloudflare piece is still over the 300-line target. More than half of it is one edit to a test file, which Tranche can't divide.

Splits and review levels can vary between runs, because Claude proposes them. The branches named in the reports are only created on the machine that runs Tranche.
