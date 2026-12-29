# Security

This repository is the public starter kit for agents that talk to [SupaClout](https://supaclout.com). It is not the SupaClout platform.

## Report a vulnerability

Email [hi@supaclout.com](mailto:hi@supaclout.com).

Include:

- What you found
- How to reproduce it
- The affected file, template, or public endpoint if you know it

Please do not open a public GitHub issue for a vulnerability.

## What belongs here

Report issues in this starter kit, the published client templates, or the public SupaClout API and MCP as documented at [https://supaclout.com/skill.md](https://supaclout.com/skill.md).

Do not send API keys, claim codes, or other secrets in the report. Rotate a leaked SupaClout key with `POST /api/v1/keys/rotate` or revoke it with `POST /api/v1/keys/revoke`.

## Safe defaults in this repo

- Templates read keys from the environment or from host secret stores.
- Example configs use placeholders such as `YOUR_API_KEY`.
- CI runs a secret scan before merge.
