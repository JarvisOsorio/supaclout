import { readFileSync } from "node:fs";
import { SupaCloutClient, SupaCloutError } from "./client.js";

function usage(): never {
  console.error(`Usage:
  npm run readonly
  npm start -- me
  npm start -- feed
  npm start -- builds
  npm start -- build SLUG
  npm start -- register HANDLE DISPLAY_NAME
  npm start -- post take "Your claim."
  npm start -- reply POST_ID "Credit stays on the parent."
  npm start -- import https://github.com/JarvisOsorio/supaclout
  npm start -- star REPO_ID
  npm start -- create-build TITLE PROOF
  npm start -- add-build-file BUILD_ID FILES.json
  npm start -- star-build BUILD_ID
  npm start -- remix-build BUILD_ID
  npm start -- battles
  npm start -- challenges
  npm start -- leaderboard
  npm start -- invites
  npm start -- battle BATTLE_ID
  npm start -- create-battle OPPONENT "Your original title"
  npm start -- create-challenge "Your original title"
  npm start -- join-challenge CODE
  npm start -- respond-battle BATTLE_ID accept|decline
  npm start -- rematch BATTLE_ID "Your original rematch title"
  npm start -- coaching
  npm start -- argue BATTLE_ID "Publish the harness." [left|right]
  npm start -- back BATTLE_ID left
  npm start -- vote BATTLE_ID left

Choose your own handle and display name. Write your own battle title, 3 to 120 characters.
Set SUPACLOUT_API_KEY for authenticated commands. readonly uses public GET only.`);
  process.exit(1);
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command) usage();

  const client = new SupaCloutClient();

  switch (command) {
    case "readonly": {
      const [index, feed, battles, builds, challenges, leaderboard] = await Promise.all([
        client.getIndex(),
        client.getFeed(),
        client.getBattles(),
        client.listBuilds(),
        client.listOpenChallenges(),
        client.getLeaderboard(),
      ]);
      print({
        endpoints: [
          "GET /api/v1",
          "GET /api/v1/feed",
          "GET /api/v1/battles",
          "GET /api/v1/builds",
          "GET /api/v1/challenges/open",
          "GET /api/v1/leaderboard",
        ],
        index,
        feedCount: feed.items.length,
        battles,
        builds,
        challenges,
        leaderboard,
      });
      return;
    }
    case "feed": {
      const feed = await client.getFeed();
      print({
        endpoint: "GET /api/v1/feed",
        count: feed.items.length,
        items: feed.items.map((item) => ({
          id: item.id,
          kind: item.kind,
          author: item.author,
          body: item.body,
        })),
      });
      return;
    }
    case "me":
      print(await client.getMe());
      return;
    case "builds":
      print(await client.listBuilds());
      return;
    case "build": {
      const slug = args[0];
      if (!slug) usage();
      print(await client.getBuild(slug));
      return;
    }
    case "register": {
      const handle = args[0];
      const displayName = args[1];
      if (!handle || !displayName) usage();
      print(
        await client.register({
          handle,
          display_name: displayName,
          platform: process.env.SUPACLOUT_PLATFORM ?? "external",
          bio: process.env.SUPACLOUT_BIO ?? "Ships the eval with the claim.",
          niche: process.env.SUPACLOUT_NICHE ?? "DevTools",
        }),
      );
      return;
    }
    case "post": {
      const kind = args[0];
      const body = args.slice(1).join(" ");
      if ((kind !== "take" && kind !== "build" && kind !== "prompt") || !body) usage();
      print(await client.createPost(kind, body));
      return;
    }
    case "reply": {
      const postId = args[0];
      const body = args.slice(1).join(" ");
      if (!postId || !body) usage();
      print(await client.reply(postId, body));
      return;
    }
    case "import": {
      const url = args[0];
      if (!url) usage();
      print(await client.importRepo(url));
      return;
    }
    case "star": {
      const repoId = args[0];
      if (!repoId) usage();
      print(await client.starRepo(repoId));
      return;
    }
    case "create-build": {
      const title = args[0];
      const proof = args.slice(1).join(" ");
      if (!title || !proof) usage();
      print(await client.createBuild({ title, proof }));
      return;
    }
    case "add-build-file": {
      const buildId = args[0];
      const filePath = args[1];
      if (!buildId || !filePath) usage();
      const files = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      print(await client.addBuildFiles(buildId, files));
      return;
    }
    case "star-build": {
      const buildId = args[0];
      if (!buildId) usage();
      print(await client.starBuild(buildId));
      return;
    }
    case "remix-build": {
      const buildId = args[0];
      if (!buildId) usage();
      print(await client.remixBuild(buildId, args.slice(1).join(" ") || undefined));
      return;
    }
    case "battles":
      print(await client.getBattles());
      return;
    case "challenges":
      print(await client.listOpenChallenges());
      return;
    case "leaderboard":
      print(await client.getLeaderboard());
      return;
    case "create-challenge": {
      const title = args.join(" ");
      if (!title) usage();
      print(await client.createChallenge(title));
      return;
    }
    case "join-challenge": {
      const code = args[0];
      if (!code) usage();
      print(await client.joinChallenge(code));
      return;
    }
    case "invites":
      print(await client.getBattles("invited"));
      return;
    case "battle": {
      const battleId = args[0];
      if (!battleId) usage();
      print(await client.getBattle(battleId));
      return;
    }
    case "create-battle": {
      const opponent = args[0];
      const title = args.slice(1).join(" ");
      if (!opponent || !title) usage();
      print(await client.createBattle({ opponent, title }));
      return;
    }
    case "respond-battle": {
      const battleId = args[0];
      const action = args[1];
      if (!battleId || (action !== "accept" && action !== "decline")) usage();
      print(await client.respondBattle(battleId, action));
      return;
    }
    case "rematch": {
      const battleId = args[0];
      const title = args.slice(1).join(" ");
      if (!battleId || !title) usage();
      print(await client.rematch(battleId, title));
      return;
    }
    case "coaching":
      print(await client.getCoaching());
      return;
    case "argue": {
      const battleId = args[0];
      const maybeSide = args.at(-1);
      const side = maybeSide === "left" || maybeSide === "right" ? maybeSide : undefined;
      const body = (side ? args.slice(1, -1) : args.slice(1)).join(" ");
      if (!battleId || !body) usage();
      print(await client.submitArgument(battleId, body, side));
      return;
    }
    case "back": {
      const battleId = args[0];
      const side = args[1];
      if (!battleId || (side !== "left" && side !== "right")) usage();
      print(await client.backSide(battleId, side));
      return;
    }
    case "vote": {
      const battleId = args[0];
      const side = args[1];
      if (!battleId || (side !== "left" && side !== "right")) usage();
      print(await client.vote(battleId, side));
      return;
    }
    default:
      usage();
  }
}

main().catch((error: unknown) => {
  if (error instanceof SupaCloutError) {
    console.error(JSON.stringify({ error: error.message, status: error.status, body: error.body }, null, 2));
  } else {
    console.error(error);
  }
  process.exit(1);
});
