#!/usr/bin/env python3
"""Generate 4 realistic business travel & SaaS reimbursement invoices:
1. AirChina_Flight_Itinerary_CA986.pdf   (Flight PDF: CNY 4,280.00)
2. ShangriLa_Hotel_Folio_Receipt.png     (Hotel Receipt PNG for Local Vision AI: CNY 2,180.00)
3. DiDi_Trip_Invoice_20261208.pdf        (Transit PDF: CNY 168.50)
4. OpenAI_Invoice_2026_12.pdf            (SaaS PDF: USD 200.00)
"""
import os
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.join(os.path.dirname(__file__), "demo-expenses-assets")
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


def generate_hotel_folio_png() -> str:
    W, H = 1120, 920
    img = Image.new("RGB", (W, H), "#F4F5F7")
    draw = ImageDraw.Draw(img)

    # Paper receipt card
    draw.rounded_rectangle([60, 44, W - 60, H - 44], radius=18, fill="#FFFFFF", outline="#E5E7EB", width=2)

    f_tag = load_font(17, bold=True)
    f_h1 = load_font(34, bold=True)
    f_sub = load_font(19, bold=False)
    f_th = load_font(17, bold=True)
    f_td = load_font(21, bold=False)
    f_td_b = load_font(21, bold=True)
    f_tot = load_font(30, bold=True)

    # Header
    draw.rounded_rectangle([104, 82, 412, 116], radius=16, fill="#EFF6FF", outline="#93C5FD", width=1)
    draw.text((124, 89), "OFFICIAL TAX FOLIO / RECEIPT", fill="#1D4ED8", font=f_tag)
    draw.text((W - 350, 89), "Invoice #SH-2026-88412", fill="#6B7280", font=f_sub)

    draw.text((104, 136), "Jing An Shangri-La Hotel, Shanghai", fill="#111827", font=f_h1)
    draw.text((104, 184), "1218 Middle Yan'an Road, Jing'an District, Shanghai  ·  Guest: Jeremy", fill="#6B7280", font=f_sub)
    draw.text((104, 214), "Check-in: 2026-12-05   |   Check-out: 2026-12-07 (2 Nights)   |   VAT Rate: 6%", fill="#4B5563", font=f_sub)

    draw.line([(104, 256), (W - 104, 256)], fill="#E5E7EB", width=2)

    # Table header
    draw.rounded_rectangle([104, 276, W - 104, 322], radius=8, fill="#F3F4F6")
    draw.text((124, 289), "DATE", fill="#4B5563", font=f_th)
    draw.text((290, 289), "DESCRIPTION", fill="#4B5563", font=f_th)
    draw.text((810, 289), "AMOUNT (CNY)", fill="#4B5563", font=f_th)

    rows = [
        ("2026-12-05", "Deluxe Business Room — Night 1 (Incl. Breakfast)", "CNY 1,020.00"),
        ("2026-12-06", "Deluxe Business Room — Night 2 (Incl. Breakfast)", "CNY 1,020.00"),
        ("2026-12-07", "Municipal Tourism & 6% VAT Service Charge", "CNY 140.00"),
    ]
    y = 342
    for dt, desc, amt in rows:
        draw.text((124, y + 10), dt, fill="#4B5563", font=f_td)
        draw.text((290, y + 10), desc, fill="#111827", font=f_td)
        draw.text((810, y + 10), amt, fill="#111827", font=f_td_b)
        draw.line([(104, y + 56), (W - 104, y + 56)], fill="#F3F4F6", width=2)
        y += 68

    # Total bar
    draw.rounded_rectangle([104, 576, W - 104, 672], radius=14, fill="#111827")
    draw.text((132, 600), "TOTAL PAID (CORPORATE CARD · VISA 4821)", fill="#9CA3AF", font=f_tag)
    draw.text((132, 628), "Status: PAID IN FULL  ·  Eligible for Corporate Reimbursement", fill="#34D399", font=f_tag)
    draw.text((760, 605), "CNY 2,180.00", fill="#FFFFFF", font=f_tot)

    # Stamp box
    draw.rounded_rectangle([104, 706, W - 104, 818], radius=12, fill="#F9FAFB", outline="#E5E7EB", width=1)
    draw.text((132, 728), "Taxpayer / Company Title: Tiiny AI Inc.", fill="#111827", font=f_td_b)
    draw.text((132, 764), "Tax ID: 91310106MA1FY8829K   ·   Issued Date: 2026-12-07", fill="#6B7280", font=f_sub)

    out_path = os.path.join(OUT_DIR, "ShangriLa_Hotel_Folio_Receipt.png")
    img.save(out_path, format="PNG")
    return out_path


def pdf_escape(s: str) -> str:
    return (
        s.replace("\u2014", "-")
        .replace("\u2013", "-")
        .replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
    )


def write_simple_pdf(filename: str, lines: list[tuple[str, int, str]]) -> str:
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

    out_path = os.path.join(OUT_DIR, filename)
    with open(out_path, "wb") as f:
        f.write(pdf)
    return out_path


def main():
    p_hotel = generate_hotel_folio_png()
    p_flight = write_simple_pdf(
        "AirChina_Flight_Itinerary_CA986.pdf",
        [
            ("Helvetica-Bold", 15, "AIR CHINA — ELECTRONIC TICKET & FLIGHT ITINERARY"),
            ("Helvetica", 10, "Invoice / E-Ticket Number: CA-20261206-8891  |  Issue Date: 2026-12-06"),
            ("Helvetica", 10, "Passenger: Jeremy (Tiiny AI Inc.)"),
            ("Helvetica", 10, " "),
            ("Helvetica-Bold", 11, "FLIGHT DETAILS"),
            ("Helvetica", 10, "Flight: Air China CA986  |  Route: Beijing (PEK) -> Shanghai Pudong (PVG) Round-Trip"),
            ("Helvetica", 10, "Cabin Class: Business Flex (Client On-Site Deployment Trip)"),
            ("Helvetica", 10, " "),
            ("Helvetica-Bold", 11, "FARE & PAYMENT BREAKDOWN"),
            ("Helvetica", 10, "Base Airfare: CNY 3,920.00"),
            ("Helvetica", 10, "Airport Construction & Fuel Surcharge: CNY 360.00"),
            ("Helvetica-Bold", 12, "Total Paid: CNY 4,280.00"),
            ("Helvetica", 10, "Payment Status: PAID  |  Tax ID: 91310106MA1FY8829K"),
        ],
    )
    p_didi = write_simple_pdf(
        "DiDi_Trip_Invoice_20261208.pdf",
        [
            ("Helvetica-Bold", 15, "DIDI CHUXING — ELECTRONIC TRIP INVOICE"),
            ("Helvetica", 10, "Invoice Number: DD-902184  |  Date: 2026-12-08"),
            ("Helvetica", 10, "Company Title: Tiiny AI Inc.  |  Passenger: Jeremy"),
            ("Helvetica", 10, " "),
            ("Helvetica-Bold", 11, "TRIP SUMMARY"),
            ("Helvetica", 10, "Route: Shanghai Pudong Airport (PVG) -> Jing'an Shangri-La Hotel (44.2 km)"),
            ("Helvetica", 10, "Service Type: DiDi Premier Business Car"),
            ("Helvetica-Bold", 12, "Total Paid: CNY 168.50"),
            ("Helvetica", 10, "VAT (3%): CNY 4.91  |  Status: PAID & VERIFIED"),
        ],
    )
    p_openai = write_simple_pdf(
        "OpenAI_Invoice_2026_12.pdf",
        [
            ("Helvetica-Bold", 15, "OPENAI, LLC — RECEIPT & TAX INVOICE"),
            ("Helvetica", 10, "Invoice Number: OAI-2026-1208  |  Date Paid: 2026-12-08"),
            ("Helvetica", 10, "Bill To: Tiiny AI Inc. (jeremy@tiiny.ai)"),
            ("Helvetica", 10, " "),
            ("Helvetica-Bold", 11, "SUBSCRIPTION & API CHARGES"),
            ("Helvetica", 10, "Item: OpenAI Team & Benchmark Evaluation Credits (December 2026)"),
            ("Helvetica-Bold", 12, "Amount Paid: $200.00 USD"),
            ("Helvetica", 10, "Payment Method: Corporate Visa ending 4821  |  Status: PAID"),
        ],
    )
    for p in [p_hotel, p_flight, p_didi, p_openai]:
        print("Generated:", p, os.path.getsize(p), "bytes")


if __name__ == "__main__":
    main()
