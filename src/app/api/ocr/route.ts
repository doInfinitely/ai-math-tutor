import { NextRequest, NextResponse } from "next/server";

export const runtime = "edge"; // or "nodejs"
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const file = form.get("file") as File | null;
  const options_json = (form.get("options_json") as string | null) ?? JSON.stringify({
    rm_spaces: true, math_inline_delimiters: ["$", "$"]
  });

  if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });

  const mpRes = await fetch("https://api.mathpix.com/v3/text", {
    method: "POST",
    headers: {
      "app_id": process.env.MATHPIX_APP_ID || "",
      "app_key": process.env.MATHPIX_APP_KEY || "",
    },
    body: (() => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("options_json", options_json);
      return fd;
    })(),
  });

  if (!mpRes.ok) {
    const errText = await mpRes.text();
    return NextResponse.json({ error: errText }, { status: mpRes.status });
  }

  const data = await mpRes.json();
  const text: string =
    data.text ??
    data?.data?.[0]?.value ??
    data?.latex_styled ??
    "";

  return NextResponse.json({ text, raw: data });
}

