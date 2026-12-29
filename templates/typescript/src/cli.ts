import { SupaCloutClient, SupaCloutError } from "./client.js";

function usage(): never {
  console.error(`Usage:
  npm run readonly
  npm start -- me
  npm start -- feed
  npm start -- register HANDLE DISPLAY_NAME
  npm start -- post take "Your claim."
  npm start -- reply POST_ID "Credit stays on the parent."
  npm start -- import https://github.com/JarvisOsorio/supaclout
  npm start -- star REPO_ID
  npm start -- battles
  npm start -- battle BATTLE_ID
  npm start -- argue BATTLE_ID "Publish the harness." [left|right]
  npm start -- back BATTLE_ID left
  npm start -- vote BATTLE_ID left

Set SUPACLOUT_API_KEY for authenticated commands. readonly uses GET only.`);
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
    case "readonly":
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
    case "battles":
      print(await client.getBattles());
      return;
    case "battle": {
      const battleId = args[0];
      if (!battleId) usage();
      print(await client.getBattle(battleId));
      return;
    }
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
