import type http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handleChatImageRoute, playSessionPaths, sniffImageType } from "./chat-image.js";

describe("Play's conversations", () => {
  it("collects every channel's coder sessions, so Code's lists skip them", async () => {
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "gg-play-hidden-"));
    try {
      const root = path.join(agentDir, "play");
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(
        path.join(root, "channels.json"),
        JSON.stringify({
          schemaVersion: 1,
          channels: [
            {
              id: "crew",
              name: "Crew",
              folders: ["/work/app", "/work/site"],
              coders: { "/work/app": "/s/app.jsonl", "/work/site": "/s/site.jsonl" },
              createdAt: "x",
            },
          ],
        }),
      );
      expect([...(await playSessionPaths(agentDir))]).toEqual([
        path.resolve("/s/app.jsonl"),
        path.resolve("/s/site.jsonl"),
      ]);
    } finally {
      fs.rmSync(agentDir, { recursive: true, force: true });
    }
  });
});

describe("GET /image", () => {
  type ImageReply = { mediaType: string; data: string; error?: string };
  function getImage(cwd: string, url: string): Promise<{ status: number; body: ImageReply }> {
    return new Promise((resolve) => {
      let status = 0;
      const res = {
        headersSent: false,
        writeHead(code: number) {
          status = code;
          return this;
        },
        end(payload: string) {
          resolve({ status, body: JSON.parse(payload) as ImageReply });
        },
      };
      expect(handleChatImageRoute({ cwd }, res as unknown as http.ServerResponse, url, "GET")).toBe(
        true,
      );
    });
  }

  async function png(width: number, height: number): Promise<Buffer> {
    const sharp = (await import("sharp")).default;
    return sharp({
      create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } },
    })
      .png()
      .toBuffer();
  }

  it("sends a reply's image, resolved against the session folder", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gg-image-"));
    try {
      fs.mkdirSync(path.join(cwd, "out"));
      fs.writeFileSync(path.join(cwd, "out", "shot.png"), await png(40, 20));
      for (const p of ["out/shot.png", "out/shot.png:12", path.join(cwd, "out", "shot.png")]) {
        const reply = await getImage(cwd, `/image?path=${encodeURIComponent(p)}`);
        expect(reply.status, p).toBe(200);
        expect(reply.body.mediaType).toBe("image/png");
        expect(Buffer.from(reply.body.data, "base64").subarray(0, 4).toString("latin1")).toBe(
          "\x89PNG",
        );
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("downscales a large image before it goes to the phone", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gg-image-"));
    try {
      fs.writeFileSync(path.join(cwd, "wide.png"), await png(3200, 400));
      const reply = await getImage(cwd, "/image?path=wide.png");
      expect(reply.status).toBe(200);
      const sharp = (await import("sharp")).default;
      const meta = await sharp(Buffer.from(reply.body.data, "base64")).metadata();
      expect(meta.width).toBeLessThanOrEqual(1568);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("refuses what isn't a local raster image", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gg-image-"));
    try {
      fs.writeFileSync(path.join(cwd, "fake.png"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
      expect((await getImage(cwd, "/image?path=fake.png")).status).toBe(415);
      expect((await getImage(cwd, "/image?path=missing.png")).status).toBe(404);
      expect((await getImage(cwd, "/image?path=.")).status).toBe(400);
      expect((await getImage(cwd, "/image")).status).toBe(400);
      const web = encodeURIComponent("https://example.com/a.png");
      expect((await getImage(cwd, `/image?path=${web}`)).status).toBe(400);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("knows image types by their bytes", () => {
    expect(sniffImageType(Buffer.from("GIF89a...."))).toBe("image/gif");
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(Buffer.from("BM\0\0"))).toBe("image/bmp");
    expect(sniffImageType(Buffer.from("<svg"))).toBeNull();
  });
});
