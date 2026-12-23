# Pong

A neon take on the classic, built with HTML5 Canvas and plain JavaScript (no dependencies, no build step).

Play it at [wilbertverayin.com/pong](https://wilbertverayin.com/pong/).

## Features

- Vertical court: play the CPU (Easy, Normal, Hard) or a friend on the same device
- Keyboard, mouse and multi-touch controls; the mouse hides after 3 seconds of stillness
- Edge hits give steeper angles; moving the paddle while hitting curves the ball
- Power-ups you collect by bouncing the ball through them: Wide paddle, Shrink rival, Multi-ball, Shield (or play Classic with none)
- Ball speeds up every rally, with trails, particles, screen shake and synth sound effects
- A CPU vs CPU match plays behind the menu

## Controls

| Action | Keys |
| --- | --- |
| Bottom paddle | `A` `D`, mouse, or touch the bottom half |
| Top paddle | `Left` `Right`, or touch the top half (in solo the arrows move your paddle too) |
| Pause | `Esc` or `P` |
| Sound | `M` |

## Performance

- Fixed 120 Hz physics step with substepped collisions, so fast balls never pass through paddles
- Static court drawn once to an offscreen canvas; glows are prerendered sprites instead of `shadowBlur`
- Particles and the ball trail use preallocated typed arrays, so the game loop does not allocate
- Pixel ratio capped at 2; the game pauses when the tab is hidden
