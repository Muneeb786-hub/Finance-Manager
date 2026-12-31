export function isWriteConflict(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2034")
}

/** Rerun a serializable transaction that PostgreSQL rolled back because of a write conflict. */
export async function retryOnWriteConflict<T>(run: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (!isWriteConflict(error) || attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, attempt * 20 + Math.random() * 20))
    }
  }
}
