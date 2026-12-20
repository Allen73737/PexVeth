import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../../database/client";
import { projectChunks, projectDocuments } from "../../database/schema";
import type { ProviderRegistry } from "../../providers/registry";
import { formatModelRef } from "../../providers/router";
import { createId } from "@pexveth/shared-utils";
import { chunk } from "./retrieval";

const BATCH = 32;
const MAX_CHUNKS = 3_000;
const TIME_MS = 30_000;

const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

/**
 * Search by meaning over a project's files (D-028). Pieces are turned into vectors once, by the
 * model the user chose for the project, and kept. Any failure leaves keyword search to work alone.
 */
export class SemanticIndex {
  constructor(
    private readonly db: Database,
    private readonly registry: ProviderRegistry,
  ) {}

  private async embedder(model: string) {
    const m = (await this.registry.embeddingModels()).find((x) => formatModelRef(x) === model);
    const entry = m && this.registry.get(m.provider);
    if (!m || !entry) throw new Error(`The embedding model ${model} is not available right now.`);
    return (input: string[], signal: AbortSignal) => entry.adapter.embed({ providerModelId: m.providerModelId, input, requestId: createId("request"), signal }).then((r) => r.vectors);
  }

  /** Chunks of the project's files closest to `query`, best first. Indexes what is missing first. */
  async rank(projectId: string, model: string, query: string, limit = 8): Promise<{ name: string; ordinal: number }[]> {
    const signal = AbortSignal.timeout(TIME_MS);
    const embed = await this.embedder(model);
    const docs = await this.db
      .select({ id: projectDocuments.id, name: projectDocuments.name, content: projectDocuments.content })
      .from(projectDocuments)
      .where(and(eq(projectDocuments.projectId, projectId), eq(projectDocuments.kind, "file")));
    if (!docs.length) return [];
    const ids = docs.map((d) => d.id);
    const stored = await this.db
      .select()
      .from(projectChunks)
      .where(and(inArray(projectChunks.documentId, ids), eq(projectChunks.model, model)));
    const have = new Set(stored.map((c) => `${c.documentId}:${c.ordinal}`));
    const missing = docs
      .flatMap((d) => chunk(d.content).map((text, ordinal) => ({ documentId: d.id, ordinal, text: `${d.name}\n${text}` })))
      .filter((c) => !have.has(`${c.documentId}:${c.ordinal}`))
      .slice(0, Math.max(0, MAX_CHUNKS - stored.length));
    for (let i = 0; i < missing.length; i += BATCH) {
      const part = missing.slice(i, i + BATCH);
      const vectors = await embed(part.map((c) => c.text), signal);
      const rows = part.map((c, j) => ({ documentId: c.documentId, ordinal: c.ordinal, model, vector: vectors[j]! }));
      await this.db.insert(projectChunks).values(rows);
      stored.push(...rows);
    }
    const [q] = await embed([query], signal);
    const names = new Map(docs.map((d) => [d.id, d.name]));
    const ranked = stored.map((c) => ({ name: names.get(c.documentId) ?? "", ordinal: c.ordinal, score: cosine(q!, c.vector) })).sort((a, b) => b.score - a.score);
    // Scores differ by model, so only pieces nearly as close as the best one count as matches.
    const best = ranked[0]?.score ?? 0;
    return ranked.filter((c) => c.score > 0 && c.score >= best * 0.8).slice(0, limit);
  }
}
