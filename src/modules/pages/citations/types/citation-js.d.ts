declare module '@citation-js/core' {
  export class Cite {
    data: Array<Record<string, unknown>>;
    constructor(input?: unknown, options?: Record<string, unknown>);
    format(type: string, options?: Record<string, unknown>): string;
    static async(
      input: unknown,
      options?: Record<string, unknown>,
    ): Promise<Cite>;
  }

  export const plugins: {
    input: {
      chainLink: (input: unknown) => unknown;
      chain: (input: unknown, options?: Record<string, unknown>) => unknown;
    };
    config: {
      get: (name: string) => unknown;
    };
  };
}

declare module '@citation-js/plugin-bibtex';
declare module '@citation-js/plugin-csl';
declare module '@citation-js/plugin-ris';
