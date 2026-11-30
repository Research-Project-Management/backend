/**
 * templates/domain/catalog.seeds.ts
 * Curated raw academic template seed entries for the built-in Flyweight catalog.
 */

import { TemplateCategory, TemplateCompiler } from './policy';

export interface CatalogSeed {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly category: TemplateCategory;
  readonly description: string;
  readonly compiler: TemplateCompiler;
  readonly mainFile: string;
  readonly author: string;
  readonly tags: readonly string[];
  readonly files: Readonly<Record<string, string>>;
}

export const CATALOG_SEEDS: readonly CatalogSeed[] = [
  {
    id: '10000000-0000-0000-0000-000000000001', slug: 'ieee-transactions', name: 'IEEE Transactions Article',
    category: 'journal', compiler: 'pdflatex', mainFile: 'bare_jrnl.tex', author: 'IEEE',
    description: 'Standard IEEE Transactions template for journal publications and archival papers.',
    tags: ['ieee', 'journal', 'engineering', 'transactions'],
    files: {
      'bare_jrnl.tex': `\\documentclass[journal]{IEEEtran}
\\usepackage{amsmath,amsfonts}
\\usepackage{algorithmic}
\\usepackage{algorithm}
\\usepackage{array}
\\usepackage{graphicx}
\\usepackage{cite}

\\begin{document}
\\title{A Sample Article Using IEEEtran.cls for IEEE Transactions}
\\author{Flux Author, \\IEEEmembership{Senior Member,~IEEE}}
\\maketitle

\\begin{abstract}
This document provides the standard layout for IEEE Transactions articles.
\\end{abstract}

\\begin{IEEEkeywords}
IEEEtran, journal, LaTeX, template.
\\end{IEEEkeywords}

\\section{Introduction}
\\IEEEPARstart{T}{his} document demonstrates the standard layout for IEEE transactions papers \\cite{example2026}.

\\bibliographystyle{IEEEtran}
\\bibliography{references}
\\end{document}
`,
      'references.bib': `@article{example2026,
  author = {Doe, John and Smith, Jane},
  title = {Modern Collaborative Scientific Publishing},
  journal = {IEEE Transactions on Software Engineering},
  year = {2026},
  volume = {52},
  number = {4},
  pages = {100--115}
}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000013', slug: 'ieee-conference', name: 'IEEE Conference Paper (2-Column)',
    category: 'conference', compiler: 'pdflatex', mainFile: 'main.tex', author: 'IEEE',
    description: 'Standard IEEE 2-column format for conference proceedings, symposiums, and workshops.',
    tags: ['ieee', 'conference', '2-column', 'ieeetran'],
    files: {
      'main.tex': `\\documentclass[conference]{IEEEtran}
\\usepackage{cite}
\\usepackage{amsmath,amssymb,amsfonts}
\\usepackage{graphicx}
\\usepackage{xcolor}

\\begin{document}
\\title{Conference Paper Title}
\\author{\\IEEEauthorblockN{First Author}
\\IEEEauthorblockA{\\textit{Dept. of Computer Science} \\\\
\\textit{Flux Research Lab}\\\\
author@flux.org}}
\\maketitle

\\begin{abstract}
Guidelines for preparing IEEE 2-column conference papers using LaTeX.
\\end{abstract}

\\section{Introduction}
Prior investigations have explored collaborative authoring \\cite{vaswani2017attention}.

\\bibliographystyle{IEEEtran}
\\bibliography{references}
\\end{document}
`,
      'references.bib': `@inproceedings{vaswani2017attention,
  title = {Attention Is All You Need},
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob},
  booktitle = {Advances in Neural Information Processing Systems},
  volume = {30},
  year = {2017}
}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000002', slug: 'acm-sigconf', name: 'ACM Conference Proceedings (SIGCONF)',
    category: 'conference', compiler: 'pdflatex', mainFile: 'sample-sigconf.tex', author: 'Association for Computing Machinery',
    description: 'Standard ACM Primary Article Template for computer science conferences (SIGCONF layout).',
    tags: ['acm', 'conference', 'cs', 'proceedings', 'sigconf'],
    files: {
      'sample-sigconf.tex': `\\documentclass[sigconf]{acmart}
\\setcopyright{acmlicensed}
\\copyrightyear{2026}
\\acmYear{2026}

\\begin{document}
\\title{An ACM SIGCONF Proceedings Template}
\\author{Flux Contributor}
\\affiliation{%
  \\institution{Flux Institute}
  \\city{Hanoi}
  \\country{Vietnam}
}
\\email{author@flux.org}

\\begin{abstract}
An abstract template following the ACM sigconf formatting style guidelines.
\\end{abstract}

\\maketitle

\\section{Introduction}
ACM conferences adhere to the standardized acmart class \\cite{flux2026}.

\\bibliographystyle{ACM-Reference-Format}
\\bibliography{sample}
\\end{document}
`,
      'sample.bib': `@inproceedings{flux2026,
  author = {Flux Team},
  title = {Distributed Realtime Overleaf-Compatible Architecture},
  booktitle = {Proceedings of the ACM CSCW},
  year = {2026},
  pages = {1--12}
}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000003', slug: 'springer-lncs', name: 'Springer LNCS Conference Proceedings',
    category: 'conference', compiler: 'pdflatex', mainFile: 'llncs.tex', author: 'Springer Nature',
    description: 'Springer Lecture Notes in Computer Science (LNCS) conference proceedings layout.',
    tags: ['springer', 'lncs', 'conference', 'ai'],
    files: {
      'llncs.tex': `\\documentclass[runningheads]{llncs}
\\usepackage{graphicx}
\\usepackage{amsmath}

\\begin{document}
\\title{Contribution Title}
\\titlerunning{Abbreviated paper title}
\\author{First Author\\inst{1} \\and Second Author\\inst{2}}
\\institute{Institute One \\and Institute Two}
\\maketitle

\\begin{abstract}
The abstract should summarize the contents of the paper in 150--250 words.
\\keywords{First keyword \\and Second keyword.}
\\end{abstract}

\\section{Introduction}
Springer LNCS papers provide clean academic proceedings formatting.
\\end{document}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000004', slug: 'arxiv-preprint', name: 'arXiv Minimal Clean Preprint',
    category: 'journal', compiler: 'pdflatex', mainFile: 'main.tex', author: 'Flux Community',
    description: 'Clean single-column preprint template tuned for fast compilation and arXiv submission.',
    tags: ['arxiv', 'preprint', 'minimal', 'math', 'physics'],
    files: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,amsfonts}
\\usepackage{hyperref}

\\title{\\textbf{On the Structure of Efficient Realtime Collaboration}}
\\author{Flux Research Group}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
A lightweight preprint layout suitable for rapid mathematics and physics submissions.
\\end{abstract}

\\section{Introduction}
Edit this file to begin authoring your paper.
\\end{document}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000005', slug: 'masters-thesis', name: 'Master & PhD Dissertation',
    category: 'thesis', compiler: 'xelatex', mainFile: 'thesis.tex', author: 'Academic Press',
    description: 'Multi-chapter university thesis & dissertation template with front matter and modular chapters.',
    tags: ['thesis', 'dissertation', 'phd', 'master', 'university'],
    files: {
      'thesis.tex': `\\documentclass[12pt,oneside]{book}
\\usepackage[margin=1.2in]{geometry}
\\usepackage{setspace}
\\doublespacing

\\title{My Doctoral Dissertation}
\\author{Candidate Name}
\\date{\\today}

\\begin{document}
\\frontmatter
\\maketitle

\\chapter*{Abstract}
This dissertation investigates advances in collaborative scientific publishing.
\\tableofcontents

\\mainmatter
\\chapter{Introduction}
\\input{chapters/intro.tex}

\\chapter{Conclusion}
\\input{chapters/conclusion.tex}
\\end{document}
`,
      'chapters/intro.tex': `\\section{Background}\nBackground and motivation for this dissertation.\n`,
      'chapters/conclusion.tex': `\\section{Future Outlook}\nSummary of contributions and future research.\n`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000006', slug: 'academic-cv', name: 'Academic Curriculum Vitae (CV)',
    category: 'cv', compiler: 'xelatex', mainFile: 'cv.tex', author: 'Flux Community',
    description: 'Modern academic curriculum vitae template for researchers, postdocs, and faculty.',
    tags: ['cv', 'resume', 'academic', 'career'],
    files: {
      'cv.tex': `\\documentclass[11pt,a4paper]{article}
\\usepackage[margin=0.75in]{geometry}
\\usepackage{hyperref}

\\begin{document}
\\begin{center}
  {\\LARGE \\textbf{Dr. Alex Mercer}}\\\\
  Department of Computer Science \\textbar{} researcher@flux.org
\\end{center}

\\section*{Education}
\\textbf{Ph.D. in Computer Science}, University of Excellence \\hfill 2022--2026

\\section*{Publications}
\\begin{enumerate}
  \\item \\textbf{A. Mercer et al.}, \`\`High-Performance CRDT Synthesis'', \\textit{ACM SIGCOMM}, 2025.
\\end{enumerate}
\\end{document}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000007', slug: 'beamer-presentation', name: 'Beamer Presentation Slides',
    category: 'presentation', compiler: 'pdflatex', mainFile: 'presentation.tex', author: 'Flux Community',
    description: 'Professional academic slide deck built on the LaTeX Beamer Madrid theme.',
    tags: ['slides', 'presentation', 'beamer', 'talk'],
    files: {
      'presentation.tex': `\\documentclass{beamer}
\\usetheme{Madrid}

\\title[Flux Collaboration]{Collaborative Research Presentations}
\\author{Flux Research Team}
\\institute{Flux Foundation}
\\date{\\today}

\\begin{document}
\\begin{frame}
  \\titlepage
\\end{frame}

\\begin{frame}{Overview}
  \\begin{itemize}
    \\item Native Overleaf ecosystem compatibility.
    \\item Real-time CRDT synchronization.
  \\end{itemize}
\\end{frame}
\\end{document}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000008', slug: 'academic-book', name: 'Academic Book / Monograph',
    category: 'book', compiler: 'pdflatex', mainFile: 'main.tex', author: 'Flux Academic Team',
    description: 'Comprehensive multi-chapter book template with front matter and bibliography.',
    tags: ['book', 'monograph', 'academic', 'chapters'],
    files: {
      'main.tex': `\\documentclass[11pt,a4paper,openany]{book}
\\usepackage[margin=1.2in]{geometry}
\\usepackage{amsmath,amsfonts,amssymb}
\\usepackage{hyperref}

\\title{\\textbf{Principles of Distributed Collaborative Systems}}
\\author{Author Name}
\\date{\\today}

\\begin{document}
\\frontmatter
\\maketitle
\\tableofcontents

\\mainmatter
\\chapter{Foundations}
\\section{Introduction}
Modern collaborative authoring relies on conflict-free data models \\cite{tanenbaum2007}.

\\backmatter
\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`,
      'references.bib': `@book{tanenbaum2007,
  title = {Distributed Systems: Principles and Paradigms},
  author = {Tanenbaum, Andrew S and Van Steen, Maarten},
  year = {2007},
  publisher = {Prentice-Hall}
}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000009', slug: 'formal-letter', name: 'Formal Academic & Recommendation Letter',
    category: 'letter', compiler: 'pdflatex', mainFile: 'main.tex', author: 'Flux Academic Team',
    description: 'Professional letter template for academic recommendations and institutional correspondence.',
    tags: ['letter', 'formal', 'recommendation', 'correspondence'],
    files: {
      'main.tex': `\\documentclass[11pt]{letter}
\\usepackage[margin=1in]{geometry}

\\signature{Prof. Jane Doe\\\\Department Chair}
\\address{Department of Computer Science\\\\123 University Avenue}

\\begin{document}
\\begin{letter}{Admissions Committee\\\\Graduate School of Engineering}
\\opening{Dear Members of the Committee,}
I am writing to enthusiastically recommend the applicant for your graduate program.
\\closing{Sincerely yours,}
\\end{letter}
\\end{document}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000010', slug: 'course-assignment', name: 'Coursework & Problem Set Assignment',
    category: 'assignment', compiler: 'pdflatex', mainFile: 'main.tex', author: 'Flux Academic Team',
    description: 'Structured homework and problem set template with theorem blocks and equations.',
    tags: ['assignment', 'homework', 'coursework', 'problem-set'],
    files: {
      'main.tex': `\\documentclass[11pt,a4paper]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,amsthm}

\\theoremstyle{definition}
\\newtheorem{problem}{Problem}

\\begin{document}
\\begin{center}
  {\\Large\\textbf{Problem Set 1: Graph Algorithms}} \\\\[0.4em]
  {\\small Due: \\today}
\\end{center}

\\begin{problem}
Prove that Dijkstra's algorithm computes shortest paths on non-negative graphs.
\\end{problem}

\\noindent\\textbf{Solution:} We proceed by induction on $|S|$.
\\end{document}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000011', slug: 'scientific-poster', name: 'Scientific Conference Poster',
    category: 'poster', compiler: 'pdflatex', mainFile: 'main.tex', author: 'Flux Academic Team',
    description: 'Single-page landscape A1 poster layout for academic conferences and symposiums.',
    tags: ['poster', 'conference', 'symposium', 'landscape'],
    files: {
      'main.tex': `\\documentclass[20pt,landscape]{article}
\\usepackage[a1paper,margin=1.5cm]{geometry}
\\usepackage{multicol}
\\usepackage{xcolor}

\\pagestyle{empty}
\\begin{document}
\\begin{center}
  {\\Huge\\textbf{Real-Time Collaborative Scientific Authoring}} \\\\[0.4em]
  {\\Large Author Name$^1$, Co-Author Name$^2$}
\\end{center}

\\begin{multicols}{3}
\\section*{1. Abstract}
Cloud-native LaTeX authoring with conflict-free concurrent editing.
\\section*{2. Method}
Commutative state replication with sub-50ms latency.
\\section*{3. Results}
Linear scalability across 100 concurrent authors.
\\end{multicols}
\\end{document}
`,
    },
  },
  {
    id: '10000000-0000-0000-0000-000000000012', slug: 'technical-report', name: 'Technical & Engineering Report',
    category: 'report', compiler: 'pdflatex', mainFile: 'main.tex', author: 'Flux Academic Team',
    description: 'Clean technical report with executive summary, methodology, and benchmark findings.',
    tags: ['report', 'technical', 'engineering', 'whitepaper'],
    files: {
      'main.tex': `\\documentclass[11pt,a4paper]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,hyperref}

\\title{\\textbf{Technical Report: Scalability of Compilation Sandboxes}}
\\author{Flux Systems Team}
\\date{\\today}

\\begin{document}
\\maketitle
\\begin{abstract}
Architecture and throughput benchmarks of sandboxed LaTeX compilation workers.
\\end{abstract}

\\section{Executive Summary}
Testing validates linear scalability with strict tenant isolation.
\\end{document}
`,
    },
  },
];
