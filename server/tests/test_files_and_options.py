import io
import zipfile

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from airon.files import UploadTooLarge
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def save(agent, name, data: bytes, mime=None):
    return agent.files.save(io.BytesIO(data), name, mime)


def office_bytes(kind: str) -> bytes:
    buf = io.BytesIO()
    if kind == "docx":
        import docx

        d = docx.Document()
        d.add_paragraph("Relatório trimestral de vendas")
        t = d.add_table(rows=1, cols=2)
        t.rows[0].cells[0].text, t.rows[0].cells[1].text = "Mês", "Total"
        d.save(buf)
    elif kind == "xlsx":
        from openpyxl import Workbook

        wb = Workbook()
        wb.active.title = "Gastos"
        wb.active.append(["Item", "Valor"])
        wb.active.append(["Café", 12.5])
        wb.save(buf)
    else:
        from pptx import Presentation

        p = Presentation()
        s = p.slides.add_slide(p.slide_layouts[1])
        s.shapes.title.text = "Plano de estudos de violão"
        p.save(buf)
    return buf.getvalue()


def image_bytes(fmt: str) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "gray").save(buf, fmt)
    return buf.getvalue()


@pytest.mark.parametrize(
    ("name", "expected"),
    [("vendas.docx", "Relatório trimestral"), ("gastos.xlsx", "Café\t12.5"), ("aula.pptx", "Plano de estudos")],
)
def test_office_files_are_read_as_text(agent, name, expected):
    att = save(agent, name, office_bytes(name.split(".")[1]))
    assert att["kind"] == "texto" and expected in att["text"]


def test_code_csv_and_zip_are_read_as_text(agent):
    assert "print('oi')" in save(agent, "script.py", b"print('oi')\n")["text"]
    assert "a;b" in save(agent, "dados.csv", "a;b\n1;2\n".encode("cp1252"))["text"]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("notas/leia.txt", "conteúdo de dentro do zip")
        z.writestr("imagem.bin", b"\x00\x01\x02")
    text = save(agent, "pacote.zip", buf.getvalue())["text"]
    assert "notas/leia.txt" in text and "conteúdo de dentro do zip" in text and "imagem.bin" in text


def test_media_goes_to_gemini_and_odd_images_become_png(agent, fake_llm):
    png = save(agent, "foto.png", image_bytes("PNG"), "image/png")
    assert png["kind"] == "midia" and png["gemini_uri"].endswith("foto.png")
    gif = save(agent, "anim.gif", image_bytes("GIF"), "image/gif")
    assert gif["kind"] == "midia" and fake_llm.uploads[-1] == ("anim.gif", "image/png")
    pdf = save(agent, "doc.pdf", b"%PDF-1.4 fake", "application/pdf")
    assert pdf["kind"] == "midia"
    part = agent.files.part(png)
    assert part.uri and part.mime == "image/png"


def test_media_falls_back_to_inline_when_upload_fails(agent, fake_llm):
    fake_llm.upload_fails = True
    att = save(agent, "foto.jpg", image_bytes("JPEG"), "image/jpeg")
    part = agent.files.part(att)
    assert part.uri is None and part.inline_path and part.mime == "image/jpeg"


def test_unknown_binary_is_described_only(agent):
    att = save(agent, "programa.exe", b"MZ\x00\x00\x90binario", "application/x-msdownload")
    part = agent.files.part(att)
    assert att["kind"] == "binario" and part.text is None and not part.is_media
    assert "programa.exe" in part.description


def test_files_are_kept_in_the_vault(agent, cfg):
    att = save(agent, "Meu Relatório.txt", "olá".encode())
    assert att["path"].startswith("Anexos/") and " " not in att["path"]
    assert (cfg.vault / att["path"]).read_text(encoding="utf-8") == "olá"
    index = (cfg.vault / "Anexos" / "INDEX.md").read_text(encoding="utf-8")
    assert att["path"].split("/")[1] in index
    assert "[Anexos](Anexos/INDEX.md)" in (cfg.vault / "INDEX.md").read_text(encoding="utf-8")


def test_upload_size_limit(agent):
    agent.files.max_bytes = 10
    with pytest.raises(UploadTooLarge):
        save(agent, "grande.txt", b"x" * 11)
    assert not list((agent.files.tmp_dir).glob("*"))


def test_chat_sends_files_and_keeps_them_in_history(agent, fake_llm, cfg):
    att = save(agent, "lista.txt", b"comprar leite")
    first = agent.chat("", None, [att["id"]])
    assert fake_llm.calls[-1]["message"] == "Analise o arquivo anexado."
    assert fake_llm.calls[-1]["files"][0].text == "comprar leite"
    agent.chat("e o que mais?", first.conversation_id)
    previous_user_turn = fake_llm.calls[-1]["history"][0]
    assert previous_user_turn.files and previous_user_turn.files[0].name == "lista.txt"
    log = next((cfg.vault / "Conversas").glob("2*.md")).read_text(encoding="utf-8")
    assert "Anexos: [lista.txt](../Anexos/" in log


def test_rejected_media_does_not_break_the_chat(agent, fake_llm):
    fake_llm.reject_media = True
    att = save(agent, "video.mp4", b"\x00\x00\x00 ftypmp42", "video/mp4")
    result = agent.chat("o que tem no vídeo?", None, [att["id"]])
    assert result.reply.startswith("eco:")
    assert "não aceitou" in fake_llm.calls[-1]["message"] and not fake_llm.calls[-1]["files"][0].is_media


def test_model_can_offer_option_buttons(agent, fake_llm):
    def script(system, history, message, tools):
        assert tools["mostrar_opcoes"](["Só uma"]).startswith("Não mostrei")
        tools["mostrar_opcoes"](["Versão curta", "Versão detalhada", "Versão curta", "  "], "Como prefere?", False)
        return "Posso fazer de dois jeitos."

    fake_llm.script = script
    result = agent.chat("me explica fotossíntese")
    assert result.options == {"pergunta": "Como prefere?", "opcoes": ["Versão curta", "Versão detalhada"], "multipla": False}


def test_api_upload_chat_with_attachment_and_options(agent, fake_llm):
    client = TestClient(create_app(agent, "segredo"))
    r = client.post("/upload", headers=AUTH, files={"file": ("ignorado.bin", b"linha 1\nlinha 2", "text/plain")},
                    data={"filename": "notas.txt"})
    assert r.status_code == 200
    up = r.json()
    assert up["name"] == "notas.txt" and up["tipo"] == "texto" and "lido como texto" in up["resumo"]

    fake_llm.script = lambda s, h, m, t: (t["mostrar_opcoes"](["Resumir", "Traduzir"], "", True), "Pronto.")[1]
    r = client.post("/chat", headers=AUTH, json={"message": "", "attachment_ids": [up["id"]]})
    assert r.status_code == 200
    assert r.json()["options"] == {"pergunta": "", "opcoes": ["Resumir", "Traduzir"], "multipla": True}

    assert client.post("/chat", headers=AUTH, json={"message": "", "attachment_ids": []}).status_code == 422
    assert client.post("/chat", headers=AUTH, json={"message": "oi", "attachment_ids": ["naoexiste"]}).status_code == 404
    assert client.post("/upload", files={"file": ("a.txt", b"x")}).status_code == 401
    agent.files.max_bytes = 3
    assert client.post("/upload", headers=AUTH, files={"file": ("a.txt", b"grande")}).status_code == 413
