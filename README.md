[![pages-build-deployment](https://github.com/sillypears/Sandbert-s-Basement/actions/workflows/pages/pages-build-deployment/badge.svg)](https://github.com/sillypears/Sandbert-s-Basement/actions/workflows/pages/pages-build-deployment)

# Sandbert's Space

A companion tool to review replays for Rivals of Aether 2. The site allows for frame by frame deconstructing of replay files (in known formats) to show how and what was happening at the time during each game. 

At the moment it only works on the following versions of the game (I believe I'll need to create a profile for every protocol version that gets created by the game)

* 1.8.0 - 12-01-2026 - 31433
* 1.7.5 - 11-19-2026 - 31335

## Current features:

* Follow vs static camera
* Hitboxes
* Model sillouettes
* Hurtboxes
* DI lines
* Animation names
* ECB location
* Change slot colors
* Blast zones
* Offstage resource usage
* Timeline shows spark hits and kills
* Render articles (most of them) 
* Probably other stuff I forgot at this point
* Kill spark recognition (Spark on kill)
* Purple screen (Critical hit) [doesn't do something funny yet]
* Article/Projectile parry ownership changes
* Fastfall indicator
* CC/FH indicator

## TODO

* Collision box?
* Better handling of game updates
  * After the update from 1.7.5 to 1.8.0 the pipelines built for this appear to handle the brunt of the work needed. This is because no protocols changed, just assets/internal systems.

## Controls

Use `Left`/`Right` arrows (or `A`/`D`) to move frames.

Use `Space` (or `S`) to let it play

## **DISCLAIMER**
The majority of the original work for decompiling and understanding replay file formats was started by me manually looking at the replays in a hex viewer and seeing how the game handles it in [IDA Pro](https://hex-rays.com/ida-pro) (I even pay for a license!). I've been doing this kind of thing for 20+ years. With me being old I don't have the time I used to have to spend 18+ hours a day for weeks/months/years, I do indeed use LLMs as a tool to eventually speed up the work I do. 

For this, I have an MCP plugin setup in IDA Pro 9.5 (I started this using IDA Pro 9.2) which exponentially speeds up the way I can do this kind of research. I have a nuanced take on how AI can and should be used. That boils down to:

> If this is something you can do manually, then I'm generally okay with using an AI to speed it up, because you'll have the ability to judge the output. Using it to supplant learning is bad. Learning is powerful. 

Not everyone will agree with this. AI vegans have their justifications for their takes. E/acc have theirs. Make up your own mind based on actual information. No just with this, but with everything.  

I'm just a rando on the internet who sometimes gets more out of digging into assembly code of a game than actually playing it. Hard stuck plat :)

## License

This work is licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) — see [`LICENSE`](LICENSE).

In short: use it, remix it, build on it — but **not for any commercial or monetary gain** (no selling, no paywalls). If you use it, it has to stay **free and open**: share your source under this same license, and **credit Sandbert's Space** (https://sandberts.space).

This covers my original work only (the viewer code, the research, and the recreated shapes/UI). RIVALS 2 and its assets belong to Aether Studios; this is an unofficial fan tool, not affiliated with or endorsed by them.