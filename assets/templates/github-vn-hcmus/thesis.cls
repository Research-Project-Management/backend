\NeedsTeXFormat{LaTeX2e}[2022-06-01]
\ProvidesClass{thesis}[2026/07/13 HCMUS undergraduate thesis class]

\RequirePackage{iftex}

\LoadClass[11pt,a4paper,twoside]{book}
% Mathematics
\RequirePackage{amsmath}
\RequirePackage{amssymb}
\RequirePackage{amsthm}

%==================================================
% Engine-dependent font configuration
%==================================================

\newif\ifthesispdftex

\ifPDFTeX
  \thesispdftextrue

  %------------------------------------------------
  % pdfLaTeX
  %------------------------------------------------
  \RequirePackage[T5]{fontenc}
  \RequirePackage[utf8]{inputenc}
  \RequirePackage[vietnamese,english]{babel}
  \AtBeginDocument{\selectlanguage{vietnamese}}

% Times-like font
  %\RequirePackage{newtxtext}
  %\RequirePackage{newtxmath}
  \RequirePackage{lmodern}

  % Better justification and kerning
  %\RequirePackage{microtype}

\else
  \thesispdftexfalse

  %------------------------------------------------
  % XeLaTeX / LuaLaTeX
  %------------------------------------------------
  \RequirePackage{fontspec}
  \RequirePackage{unicode-math}

  \defaultfontfeatures{Ligatures=TeX}

  \setmainfont{Times New Roman}
  \setmathfont{TeX Gyre Termes Math}

  % Vietnamese line breaking (XeLaTeX only)
  \ifXeTeX
    \XeTeXlinebreaklocale "vi"
    \XeTeXlinebreakskip = 0pt plus 1pt
  \fi

\fi

%==================================================
% LaTeX3 interface
%==================================================

\RequirePackage{xparse}

\ExplSyntaxOn

\tl_new:N \g__hcmus_thesis_university_tl
\tl_new:N \g__hcmus_thesis_school_tl
\tl_new:N \g__hcmus_thesis_faculty_tl
\tl_new:N \g__hcmus_thesis_department_tl
\tl_new:N \g__hcmus_thesis_program_tl
\tl_new:N \g__hcmus_thesis_degree_tl
\tl_new:N \g__hcmus_thesis_title_tl
\tl_new:N \g__hcmus_thesis_english_title_tl
\tl_new:N \g__hcmus_thesis_author_tl
\tl_new:N \g__hcmus_thesis_students_tl
\tl_new:N \g__hcmus_thesis_student_id_tl
\tl_new:N \g__hcmus_thesis_supervisor_tl
\tl_new:N \g__hcmus_thesis_city_tl
\tl_new:N \g__hcmus_thesis_year_tl
\tl_new:N \g__hcmus_thesis_keywords_tl
\tl_new:N \g__hcmus_thesis_logo_tl

\keys_define:nn { hcmus / thesis }
  {
    university    .tl_gset:N = \g__hcmus_thesis_university_tl,
    school        .tl_gset:N = \g__hcmus_thesis_school_tl,
    faculty       .tl_gset:N = \g__hcmus_thesis_faculty_tl,
    department    .tl_gset:N = \g__hcmus_thesis_department_tl,
    program       .tl_gset:N = \g__hcmus_thesis_program_tl,
    degree        .tl_gset:N = \g__hcmus_thesis_degree_tl,
    title         .tl_gset:N = \g__hcmus_thesis_title_tl,
    english-title .tl_gset:N = \g__hcmus_thesis_english_title_tl,
    author        .tl_gset:N = \g__hcmus_thesis_author_tl,
    students      .tl_gset:N = \g__hcmus_thesis_students_tl,
    student-id    .tl_gset:N = \g__hcmus_thesis_student_id_tl,
    supervisor    .tl_gset:N = \g__hcmus_thesis_supervisor_tl,
    city          .tl_gset:N = \g__hcmus_thesis_city_tl,
    year          .tl_gset:N = \g__hcmus_thesis_year_tl,
    keywords      .tl_gset:N = \g__hcmus_thesis_keywords_tl,
    logo          .tl_gset:N = \g__hcmus_thesis_logo_tl,
  }

\NewDocumentCommand{\ThesisSetup}{m}
  { \keys_set:nn { hcmus / thesis } {#1} }

\NewExpandableDocumentCommand{\ThesisUniversity}{} { \tl_use:N \g__hcmus_thesis_university_tl }
\NewExpandableDocumentCommand{\ThesisSchool}{} { \tl_use:N \g__hcmus_thesis_school_tl }
\NewExpandableDocumentCommand{\ThesisFaculty}{} { \tl_use:N \g__hcmus_thesis_faculty_tl }
\NewExpandableDocumentCommand{\ThesisDepartment}{} { \tl_use:N \g__hcmus_thesis_department_tl }
\NewExpandableDocumentCommand{\ThesisProgram}{} { \tl_use:N \g__hcmus_thesis_program_tl }
\NewExpandableDocumentCommand{\ThesisDegree}{} { \tl_use:N \g__hcmus_thesis_degree_tl }
\NewExpandableDocumentCommand{\ThesisTitle}{} { \tl_use:N \g__hcmus_thesis_title_tl }
\NewExpandableDocumentCommand{\ThesisEnglishTitle}{} { \tl_use:N \g__hcmus_thesis_english_title_tl }
\NewExpandableDocumentCommand{\ThesisAuthor}{} { \tl_use:N \g__hcmus_thesis_author_tl }
\NewExpandableDocumentCommand{\ThesisStudents}{} { \tl_use:N \g__hcmus_thesis_students_tl }
\NewExpandableDocumentCommand{\ThesisStudentID}{} { \tl_use:N \g__hcmus_thesis_student_id_tl }
\NewExpandableDocumentCommand{\ThesisSupervisor}{} { \tl_use:N \g__hcmus_thesis_supervisor_tl }
\NewExpandableDocumentCommand{\ThesisCity}{} { \tl_use:N \g__hcmus_thesis_city_tl }
\NewExpandableDocumentCommand{\ThesisYear}{} { \tl_use:N \g__hcmus_thesis_year_tl }
\NewExpandableDocumentCommand{\ThesisKeywords}{} { \tl_use:N \g__hcmus_thesis_keywords_tl }
\NewExpandableDocumentCommand{\ThesisLogo}{} { \tl_use:N \g__hcmus_thesis_logo_tl }

\cs_new_protected:Npn \__hcmus_thesis_missing_metadata:n #1
  {
    \ClassError{thesis}{Missing thesis metadata field: #1}
      {Set the field in \string\ThesisSetup before \string\begin{document}.}
  }

\cs_new_protected:Npn \__hcmus_thesis_require_metadata:n #1
  {
    \str_case:nnF {#1}
      {
        {university}    { \tl_if_blank:VTF \g__hcmus_thesis_university_tl    { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {school}        { \tl_if_blank:VTF \g__hcmus_thesis_school_tl        { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {faculty}       { \tl_if_blank:VTF \g__hcmus_thesis_faculty_tl       { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {department}    { \tl_if_blank:VTF \g__hcmus_thesis_department_tl    { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {program}       { \tl_if_blank:VTF \g__hcmus_thesis_program_tl       { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {degree}        { \tl_if_blank:VTF \g__hcmus_thesis_degree_tl        { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {title}         { \tl_if_blank:VTF \g__hcmus_thesis_title_tl         { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {english-title} { \tl_if_blank:VTF \g__hcmus_thesis_english_title_tl { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {author}        { \tl_if_blank:VTF \g__hcmus_thesis_author_tl        { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {students}      { \tl_if_blank:VTF \g__hcmus_thesis_students_tl      { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {student-id}    { \tl_if_blank:VTF \g__hcmus_thesis_student_id_tl    { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {supervisor}    { \tl_if_blank:VTF \g__hcmus_thesis_supervisor_tl    { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {city}          { \tl_if_blank:VTF \g__hcmus_thesis_city_tl          { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {year}          { \tl_if_blank:VTF \g__hcmus_thesis_year_tl          { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {keywords}      { \tl_if_blank:VTF \g__hcmus_thesis_keywords_tl      { \__hcmus_thesis_missing_metadata:n {#1} } { } }
        {logo}          { \tl_if_blank:VTF \g__hcmus_thesis_logo_tl          { \__hcmus_thesis_missing_metadata:n {#1} } { } }
      }
      { \ClassError{thesis}{Unknown thesis metadata field: #1}{Check the field name passed to \string\ThesisRequireMetadata.} }
  }

\NewDocumentCommand{\ThesisRequireMetadata}{m}
  { \clist_map_inline:nn {#1} { \__hcmus_thesis_require_metadata:n {##1} } }

\ExplSyntaxOff

\NewDocumentCommand{\ThesisFrontMatterChapter}{m}{%
  \cleardoublepage
  \phantomsection
  \chapter*{#1}%
  \addcontentsline{toc}{chapter}{#1}%
  \markboth{#1}{#1}%
}
