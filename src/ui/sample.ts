import type { Problem, SampleFile } from './types';

export const SAMPLE_FILES: SampleFile[] = [
  { name: 'main.tex', kind: 'tex', text: String.raw`\documentclass[a4paper,11pt]{jreport}
\usepackage[dvipdfmx]{graphicx}
\usepackage{amsmath}
\begin{document}
\title{LaTeX文書作成の実験}
\author{サンプル}
\maketitle
\tableofcontents
\include{ch1}
\include{ch2}
\include{ch3}
\bibliographystyle{junsrt}
\bibliography{reference}
\end{document}` },
  { name: 'ch1.tex', kind: 'tex', text: String.raw`\chapter{はじめに} \label{intro}

本書はArcanaTeXの画面確認用に作成した
架空のサンプル文書である。
実際の研究資料や個人情報は含まない。

\section{目的} \label{1.1}
LaTeXによる文書構造と図表の表示を確認する。
\section{構成} \label{1.2}
第2章では文書の基本構造について説明する。` },
  { name: 'ch2.tex', kind: 'tex', text: String.raw`\chapter{文書構造の基礎} \label{文書構造}

本章では、LaTeX文書を構成する基本的な要素と、それらの
関係について説明する。章や節の構成を整理することで、
文書全体の見通しがよくなり、参照や更新を行いやすくなる。
図表と参考文献を含む文書の作成手順も確認する。

\section{文書の構成} \label{2.1}
LaTeXでは、文書の構造をコマンドで指定する。
本文の記述と組版の設定を分離することができる。
章や節にはラベルを付与し、\ref{2.1}のように参照する。
文献を参照する際には\cite{１}を使用する。

\section{図表の配置} \label{2.2}
図はfigure環境、表はtable環境で管理する。
キャプションとラベルを用いることで、本文から図表を
参照することができる。以下に文書の構造を示す。

\begin{figure}[tb]
  \centering
  \includegraphics[width=0.9\linewidth]{img/structure.png}
  \caption{LaTeX文書の構成例}
  \label{fig:structure}
\end{figure}

\section{参考文献} \label{2.3}
参考文献はBibTeXなどで管理する。
この画面の数値や診断は表示確認用の見本である。
% 実際の論文を読み込んでいません。
\cite{８}

\begin{table}[tb]
  \centering
  \caption{サンプル構成}
  \label{tab:sample}
  \begin{tabular}{lc}
    \hline
    項目 & 数 \\
    \hline
    章 & 3 \\
    図 & 2 \\
    \hline
  \end{tabular}
\end{table}` },
  { name: 'ch3.tex', kind: 'tex', text: String.raw`\chapter{まとめ} \label{まとめ}

本書では、文書構造の基礎を説明した。
今後は図、表、参考文献の管理方法を確認する。

% 次の行は問題一覧の表示用の架空診断である。
\begin{figure}[tb]
  \centering
  \caption{図のサンプル}` },
  { name: 'reference.bib', kind: 'bib', text: String.raw`@book{１,
  author = {Example Author},
  title = {Sample Document Design},
  year = {2026},
  publisher = {Example Press}
}
@article{２,
  author = {Example Researcher},
  title = {A Sample of Document Structure},
  journal = {Example Journal},
  year = {2026}
}` },
  { name: 'latexmkrc', kind: 'config', text: String.raw`$latex = 'platex';
$bibtex = 'pbibtex';
$dvipdf = 'dvipdfmx %O -o %D %S';
$makeindex = 'mendex -U %O -o %D %S';
$pdf_mode = 3;` },
  { name: 'img/structure.png', kind: 'image', size: '28.4 KB' },
  { name: 'img/example.png', kind: 'image', size: '16.2 KB' },
];
export const SAMPLE_PROBLEMS: Problem[] = [
  { severity: 'warning', file: 'ch2.tex', line: 30, message: "未定義の引用：'８' が見つかりません" },
  { severity: 'error', file: 'ch3.tex', line: 7, message: "環境 'figure' が閉じられていません" },
];
export const STATS = [
  { label: '文字数', value: '2,840', delta: '+124', icon: 'file' },
  { label: 'ページ数', value: '3', delta: '+0', icon: 'layers' },
  { label: '図の枚数', value: '2', delta: '+1', icon: 'image' },
  { label: '表の枚数', value: '1', delta: '+0', icon: 'table' },
  { label: '引用数', value: '3', delta: '+1', icon: 'quote' },
  { label: '章の数', value: '3', delta: '−', icon: 'book' },
] as const;
