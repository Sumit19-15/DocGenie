# Fictional corpus evaluation

- Corpus `meridian-fixture-v1`
- Answer mode `extractive-demo`
- Embeddings `sentence-transformers/all-MiniLM-L6-v2` at revision `1110a243fdf4706b3f48f1d95db1a4f5529b4d41`
- The right page appeared in the top five for 27 of 27 answerable questions.
- Answers cited a required page for 27 of 27 answerable questions.
- Answers cited every required page for 27 of 27 answerable questions, including 5 of 5 multi-source cases.
- Answers included the expected facts for 27 of 27 answerable questions.
- The app made the correct answer or abstention decision on 30 of 30 questions. It abstained in 3 of 3 cases that required abstention.
- The evaluation API exposed 0 unauthorized retrieved or cited references and encountered 0 request failures.

Top-five scoring uses the initial authorized candidate list. Citation scoring uses final answer sources after amendment expansion. Expected fact scoring checks fixed substrings. These measurements describe this corpus and answer mode.
