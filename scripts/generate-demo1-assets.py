#!/usr/bin/env python3
"""Generate realistic, visually crisp Demo 1 assets:
1. Northstar_Q1_Pricing_Breakdown.png  (1280x860 executive pricing quote screenshot for Vision AI)
2. Northstar_Q1_Enterprise_Contract.pdf (clean readable multi-clause PDF contract for PDF AI)
"""
import os
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.join(os.path.dirname(__file__), "demo-assets")
os.makedirs(OUT_DIR, exist_ok=True)


def load_font(size: int, bold: bool = False):
    candidates = (
        [
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
            "/System/Library/Fonts/SFNS.ttf",
        ]
        if bold
        else [
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
            "/System/Library/Fonts/SFNS.ttf",
        ]
    )
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass
    return ImageFont.load_default()


def generate_pricing_png() -> str:
    W, H = 1280, 860
    img = Image.new("RGB", (W, H), "#F6F7F9")
    draw = ImageDraw.Draw(img)

    # Outer card
    draw.rounded_rectangle([48, 40, W - 48, H - 40], radius=24, fill="#FFFFFF", outline="#E5E7EB", width=2)

    # Header bar
    f_badge = load_font(18, bold=True)
    f_title = load_font(36, bold=True)
    f_sub = load_font(20, bold=False)
    f_th = load_font(18, bold=True)
    f_td = load_font(22, bold=False)
    f_td_b = load_font(22, bold=True)
    f_total = load_font(32, bold=True)
    f_note = load_font(19, bold=True)

    # Confidential badge
    draw.rounded_rectangle([92, 82, 342, 118], radius=18, fill="#FFF4E5", outline="#FDBA74", width=1)
    draw.text((112, 89), "CONFIDENTIAL QUOTE", fill="#C2410C", font=f_badge)

    draw.text((W - 320, 89), "Quote #NS-2026-1208", fill="#6B7280", font=f_sub)

    # Title & subtitle
    draw.text((92, 136), "Northstar Labs — Q1 Enterprise AI Quote", fill="#111827", font=f_title)
    draw.text((92, 186), "Prepared for Jeremy (Tiiny AI)  ·  Valid until Dec 12, 2026 (5:00 PM PT)", fill="#6B7280", font=f_sub)

    # Divider
    draw.line([(92, 232), (W - 92, 232)], fill="#E5E7EB", width=2)

    # Table header
    draw.rounded_rectangle([92, 254, W - 92, 304], radius=10, fill="#F3F4F6")
    draw.text((114, 268), "LINE ITEM", fill="#4B5563", font=f_th)
    draw.text((760, 268), "QTY", fill="#4B5563", font=f_th)
    draw.text((970, 268), "AMOUNT (USD)", fill="#4B5563", font=f_th)

    rows = [
        ("Tiiny Local AI Appliance (On-Premise Node)", "2 units", "$12,000.00", "#111827"),
        ("Tiiny Mail Enterprise Licenses (Annual)", "50 seats", "$8,000.00", "#111827"),
        ("Early-Signing Partner Discount (Before Dec 12)", "1 promo", "-$1,500.00", "#059669"),
    ]

    y = 324
    for desc, qty, amt, amt_color in rows:
        draw.text((114, y + 12), desc, fill="#111827", font=f_td)
        draw.text((760, y + 12), qty, fill="#4B5563", font=f_td)
        draw.text((970, y + 12), amt, fill=amt_color, font=f_td_b)
        draw.line([(92, y + 62), (W - 92, y + 62)], fill="#F3F4F6", width=2)
        y += 74

    # Total highlight box
    draw.rounded_rectangle([92, 562, W - 92, 656], radius=14, fill="#111827")
    draw.text((120, 588), "TOTAL CONTRACT VALUE", fill="#9CA3AF", font=f_th)
    draw.text((120, 616), "50% Deposit ($9,250) on Signing  ·  50% ($9,250) Net-15 on Go-Live", fill="#D1D5DB", font=f_badge)
    draw.text((870, 590), "$18,500.00 USD", fill="#FFFFFF", font=f_total)

    # Privacy & compliance callout
    draw.rounded_rectangle([92, 686, W - 92, 774], radius=14, fill="#EFF6FF", outline="#93C5FD", width=2)
    draw.text((118, 704), "DATA PRIVACY REQUIREMENT: 100% On-Premise Local Inference Only", fill="#1D4ED8", font=f_note)
    draw.text(
        (118, 736),
        "Zero cloud LLM egress permitted. All contracts, emails & attachments must remain on local hardware.",
        fill="#1E40AF",
        font=f_sub,
    )

    out_path = os.path.join(OUT_DIR, "Northstar_Q1_Pricing_Breakdown.png")
    img.save(out_path, format="PNG")
    return out_path


def pdf_escape(s: str) -> str:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def generate_contract_pdf() -> str:
    lines = [
        ("Helvetica-Bold", 15, "CONFIDENTIAL ENTERPRISE RETAINER & LOCAL AI AGREEMENT"),
        ("Helvetica", 10, "Contract ID: NS-2026-1208  |  Effective Date: December 8, 2026"),
        ("Helvetica", 10, "Parties: Northstar Labs Inc. (Client) & Tiiny AI Inc. (Provider)"),
        ("Helvetica", 10, " "),
        ("Helvetica-Bold", 11, "1. SCOPE & LOCAL DEPLOYMENT DELIVERABLES"),
        ("Helvetica", 10, "Provider will deliver 50 Enterprise Seats of Tiiny Mail paired with 2 Tiiny Local AI"),
        ("Helvetica", 10, "Inference Nodes deployed inside Client's private office network (zero cloud egress)."),
        ("Helvetica", 10, " "),
        ("Helvetica-Bold", 11, "2. COMMERCIAL TERMS & SIGNATURE DEADLINE"),
        ("Helvetica", 10, "Total Contract Value: $18,500.00 USD (includes $1,500 early-signing partner discount)."),
        ("Helvetica", 10, "Payment Schedule: 50% deposit ($9,250.00) upon signing; remaining $9,250.00 due Net-15"),
        ("Helvetica", 10, "following production go-live. Signature Deadline: December 12, 2026 at 5:00 PM PT."),
        ("Helvetica", 10, " "),
        ("Helvetica-Bold", 11, "3. STRICT DATA PRIVACY & ZERO CLOUD RETENTION"),
        ("Helvetica", 10, "All email indexing, PDF contract extraction, and Vision image analysis must execute"),
        ("Helvetica", 10, "100% locally on Client-controlled hardware. Zero customer data may be sent to external"),
        ("Helvetica", 10, "cloud LLM APIs (OpenAI, Anthropic, or Google Cloud) without written board approval."),
        ("Helvetica", 10, " "),
        ("Helvetica-Bold", 11, "4. AUTO-RENEWAL & LIABILITY CAP (REVIEW CAREFULLY)"),
        ("Helvetica", 10, "Auto-Renewal Trap: This agreement automatically renews for an additional 12 months at"),
        ("Helvetica", 10, "standard list price ($24,000.00/year, losing the early-signing discount) unless written"),
        ("Helvetica", 10, "cancellation notice is delivered at least 60 days prior to the renewal date."),
        ("Helvetica", 10, "Liability Cap: Provider's aggregate liability is capped at 3 months of fees paid."),
        ("Helvetica", 10, " "),
        ("Helvetica-Bold", 11, "5. AUTHORIZED SIGNATURES"),
        ("Helvetica", 10, "Client: Sarah Chen, VP of Operations, Northstar Labs Inc. (sarah@northstarlabs.io)"),
        ("Helvetica", 10, "Provider: Jeremy, Tiiny AI Inc."),
    ]

    stream_cmds = ["BT", "54 750 Td"]
    first = True
    for font_name, size, text in lines:
        font_ref = "/F2" if font_name == "Helvetica-Bold" else "/F1"
        if not first:
            stream_cmds.append(f"0 -{size + 7} Td")
        first = False
        stream_cmds.append(f"{font_ref} {size} Tf ({pdf_escape(text)}) Tj")
    stream_cmds.append("ET")
    stream_data = "\n".join(stream_cmds).encode("latin1")

    objects = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >> endobj\n",
        f"4 0 obj << /Length {len(stream_data)} >>\nstream\n".encode("latin1") + stream_data + b"\nendstream\nendobj\n",
        b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
        b"6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n",
    ]

    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(pdf))
        pdf.extend(obj)

    xref_pos = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode("latin1"))
    pdf.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        pdf.extend(f"{off:010d} 00000 n \n".encode("latin1"))

    pdf.extend(
        f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin1")
    )

    out_path = os.path.join(OUT_DIR, "Northstar_Q1_Enterprise_Contract.pdf")
    with open(out_path, "wb") as f:
        f.write(pdf)
    return out_path


if __name__ == "__main__":
    p_png = generate_pricing_png()
    p_pdf = generate_contract_pdf()
    print("Generated PNG:", p_png, os.path.getsize(p_png), "bytes")
    print("Generated PDF:", p_pdf, os.path.getsize(p_pdf), "bytes")
