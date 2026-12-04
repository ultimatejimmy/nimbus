---
trigger: always_on
---

# Release notes

- No emoji in release notes
- make sure to sound human and not like a robot or ai/llm
- release should be concise and in a markdown format. 
- use bullet points, bolding and italics where appropriate
- don't get too technical with the release notes. Keep it end-user friendly.

## Beta version numbers

- The first beta for a date is `YY.M.D-beta`, for example `26.12.4-beta`.
- Another beta on the same date adds a number after `beta`: `26.12.4-beta2`, then `26.12.4-beta3`. Never add a fourth part to the date, such as `26.12.4.1-beta`.
- If there is already a production release that day, date the beta the next day. With `26.12.3.3` released on 3 December, the beta is `26.12.4-beta`.
- Check `git tag` before choosing. Some older tags don't follow these rules, so don't copy them.

## Which part of Nimbus

- KOReader plugin releases are tagged with the version (`26.12.2.2`) and Calibre plugin releases with `calibre-` in front (`calibre-26.12.1.2`). Only cover changes to the part being released.
- The web app has no release of its own, it updates when changes to `web/` reach `main`. Mention web changes only if they matter to someone using the release, and say they are in the web app.
- GitHub drafts each release with auto-generated notes. Replace them with notes that follow these rules.


## Reddit release notes
- When asked for Reddit-specific notes, please do these things, in addition to the general rules above.
- Use appropriate tone for reddit
- Make sure to include a hr and then the Install, Feedback and Support me sections below at the end. Use the Install section that matches the release, or both if the post covers both plugins.

Install, for the KOReader plugin:

```
### Install

Get it here: https://github.com/ultimatejimmy/nimbus/releases, here are installation instructions: https://github.com/ultimatejimmy/nimbus/wiki/KOReader-Plugin#installation

If you already have this plugin and are updating, you can update it through Storefront, or download the new zip and replace the nimbus.koplugin folder, then restart KOReader.
```

Install, for the Calibre plugin:

```
### Install

Get it here: https://github.com/ultimatejimmy/nimbus/releases?q=calibre+prerelease%3Afalse&expanded=true, here are installation instructions: https://github.com/ultimatejimmy/nimbus/wiki/Calibre-Plugin#installation

If you already have this plugin and are updating, load the new NimbusCalibre.zip the same way and restart Calibre.
```

Feedback and Support me, for every post:

```
### Feedback

I'm always open to feedback. If you have ideas or issues, you can let me know. GitHub is ideal so things don't get missed:

- [GitHub issue tracker](https://github.com/ultimatejimmy/nimbus/issues)

I will also respond on Reddit or via Reddit chats. 

### Support me

I do this work for free, but if you want, you can support me via [liberapay](https://liberapay.com/ultimatejimmy), [Ko-fi](https://ko-fi.com/G0J627UAY9) or [Buy me a coffee](https://www.buymeacoffee.com/ultimatejimmy)
```
