
import { NextResponse } from "next/server";
import * as ort from "onnxruntime-node";
import path from "node:path";

export const runtime = "nodejs";

let sessionPromise: Promise<ort.InferenceSession> | null = null;

async function getSession() {
  if (!sessionPromise) {
    const modelPath = path.join(
      process.cwd(),
      "models",
      "model.onnx"
    );

    sessionPromise = ort.InferenceSession.create(modelPath, {
      executionProviders: ["cpu"],
    });
  }

  return sessionPromise;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    const temperature = Number(body.temperature);
    const humidity = Number(body.humidity);

    if (
      !Number.isFinite(temperature) ||
      !Number.isFinite(humidity)
    ) {
      return NextResponse.json(
        { error: "Temperature dan humidity harus berupa angka." },
        { status: 400 }
      );
    }

    const session = await getSession();
    const inputName = session.inputNames[0];

    const inputTensor = new ort.Tensor(
      "float32",
      new Float32Array([temperature, humidity]),
      [1, 2]
    );

    const outputs = await session.run({
      [inputName]: inputTensor,
    });

    const outputName = session.outputNames[0];
    const prediction = Number(outputs[outputName].data[0]);

    return NextResponse.json({
      temperature,
      humidity,
      predicted_water_production: Number(prediction.toFixed(2)),
      unit: "ml/jam",
    });
  } catch (error) {
    console.error("ONNX prediction error:", error);

    return NextResponse.json(
      { error: "Gagal menjalankan prediksi ONNX." },
      { status: 500 }
    );
  }
}
