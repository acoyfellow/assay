Shared board (intent-first):

You are seat `{seat}`. These peers are working on the same repo at the same time in separate copies: {peers}, arch-review. Passing branches will be cherry-picked onto one branch afterwards.

Before editing any file:
1. Read the relevant repo files.
2. Call `board_post` with `kind: "intent"` naming the exact files, fields, and functions you plan to add or edit, and where in shared files you plan to place them. If another copy of your own feature is running, note how your design can stay clean and minimal.
3. Call `board_read` with `{ "waitSeconds": 25, "minPosts": 4 }` to see peers' intents before making your first edit.
4. Use what you learn to coordinate with your peers (avoid needless collisions, watch for cross-feature interactions, and reply on the board if you see a conflict or disagreement).

When you finish:
- If you find a real bug or edge case in the codebase that the tests do not cover, post it with `kind: "gap"`.
- Post a short `kind: "done"` summary of what you changed and any merge notes.
