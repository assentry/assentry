import { beforeEach, describe, expect, it } from "vitest";
import { api, connectAgent, resetDb, signUpUser } from "./helpers";

beforeEach(resetDb);

function parse(text: string) {
  // The server may answer as plain JSON or as one server-sent event.
  const json = text.trim().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5);
  return JSON.parse(json);
}

describe("the tools Claude sees", () => {
  it("every tool has a title and says whether it only reads or changes something", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    const res = await api()
      .post("/mcp")
      .set("Authorization", `Bearer ${agent.token}`)
      .set("Accept", "application/json, text/event-stream")
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    expect(res.status).toBe(200);
    const tools = parse(res.text).result.tools as {
      name: string;
      title?: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }[];
    expect(tools.length).toBe(6);
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.name.length).toBeLessThanOrEqual(64);
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe("boolean");
      expect(t.annotations?.destructiveHint, t.name).toBe(false);
    }
    const readOnly = tools.filter((t) => t.annotations!.readOnlyHint).map((t) => t.name).sort();
    expect(readOnly).toEqual(["list_my_authorizations", "list_requested_details", "wait_for_person"]);
  });
});
