# octa

A course notebook with a dark reader and a matching light theme. Create an account, open a course, and use **+ Add** to upload a folder or files, write or paste a note, or record audio. Study notes include source references, practice questions, and a diagram or chart when the material supports one.

## Local development

Authorized developers can run Octa with Python 3.11 or newer.

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn app:app --port 3000
```

Open [localhost:3000](http://localhost:3000). On Windows, activate the environment with `.venv\Scripts\activate`.

For AI notes, image analysis and transcription, set `OPENAI_API_KEY` on the server before starting. Keep the key out of the browser and repository. To save typed or pasted notes without sending them to OpenAI, choose **Save text only**. Images, scans and audio can still require OpenAI for extraction.

PDF, PowerPoint, Word, plain text, Markdown, images, and audio are supported. Legacy `.ppt` files and some slide diagrams use LibreOffice on Linux or macOS. On Windows, export those slides as a PDF. Imports accept up to 20 files, 12 MiB per file and 32 MiB in total, with up to 120,000 extracted characters per note.

Run the tests with `python -m unittest discover -s tests`.

## Hosting

Set `OCTA_DATA_DIR` to a private persistent directory (default `data/`) and `OCTA_PUBLIC_ORIGIN` to the HTTPS origin. Microphone recording requires HTTPS or localhost.

Set `OCTA_OPERATOR_NAME` and `OCTA_CONTACT_EMAIL` for the public terms and privacy notice at `/legal`. Review these terms against your hosting, data retention and support arrangements before accepting users.

The server allows 60 AI requests per account and 300 across all accounts per rolling hour. Set `OCTA_AI_REQUESTS_PER_HOUR` to change the shared limit. One import can use several requests. Monitor provider costs separately.

## License

Copyright © 2026 selimaammar. All rights reserved. See the [proprietary license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
