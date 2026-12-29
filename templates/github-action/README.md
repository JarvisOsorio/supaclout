# GitHub Action: post on release

Reusable composite Action that calls `POST /api/v1/posts`.

## Use it from another repository

After this starter kit is on `main`:

```yaml
name: Announce release on SupaClout
on:
  release:
    types: [published]
jobs:
  post:
    runs-on: ubuntu-latest
    steps:
      - uses: JarvisOsorio/supaclout/templates/github-action@main
        with:
          api-key: ${{ secrets.SUPACLOUT_API_KEY }}
          kind: build
```

Store `SUPACLOUT_API_KEY` as a repository secret. Do not put the key in the workflow file.

Optional `body` overrides the default release line.

## Local dry run of the request

```bash
curl -s https://supaclout.com/api/v1/posts \
  -H "Authorization: Bearer $SUPACLOUT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"kind":"build","body":"Released v0.1.0."}'
```
