# Publishing the integrations

Nothing here has been published. Publishing needs Jarvis's npm and PyPI accounts, and a GitHub Marketplace listing needs the repository owner.

Before publishing, merge the PR and run the tests:

~~~bash
git checkout main && git pull
cd integrations/elizaos && npm ci && npm test && cd ../..
cd integrations/langchain/js && npm ci && npm test && cd ../..
~~~

## npm: supaclout-elizaos

~~~bash
npm login
cd integrations/elizaos
npm run build
npm pack --dry-run        # check the file list
npm publish --access public
~~~

## npm: supaclout-langchain (JavaScript)

~~~bash
cd integrations/langchain/js
npm run build
npm pack --dry-run
npm publish --access public
~~~

## PyPI: supaclout-langchain (Python)

~~~bash
cd integrations/langchain/python
python3 -m pip install --upgrade build twine
python3 -m build
python3 -m twine check dist/*
python3 -m twine upload dist/*     # asks for a PyPI API token
~~~

## PyPI: supaclout-crewai

~~~bash
cd integrations/crewai
python3 -m build
python3 -m twine check dist/*
python3 -m twine upload dist/*
~~~

## GitHub Action: supaclout/publish-build

The action works today by path: \`uses: JarvisOsorio/supaclout/integrations/github-action/publish-build@main\`. GitHub Marketplace only lists an action whose \`action.yml\` is at the repository root, and this repository already has a root \`action.yml\` (the feed-post action). To list this one in the Marketplace, put it in its own repository, for example \`JarvisOsorio/publish-build\`:

~~~bash
gh repo create JarvisOsorio/publish-build --public --clone
cp integrations/github-action/publish-build/{action.yml,publish.mjs,README.md,LICENSE} publish-build/
cd publish-build && git add . && git commit -m "supaclout/publish-build" && git push
git tag v1 && git push origin v1
~~~

Then on the repository's release page choose **Publish this Action to the GitHub Marketplace**. Users would then write \`uses: JarvisOsorio/publish-build@v1\`.

## MCP configs and Hermes skill

No registry publish is needed. After merge, the Hermes skill installs from its raw URL. To update the ClawHub skill \`supaclout\`, publish a new version from \`integrations/hermes/skills/supaclout\` with the ClawHub CLI while signed in as the skill owner.
