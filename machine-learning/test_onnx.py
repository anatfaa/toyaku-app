import joblib
import pandas as pd
import numpy as np
import onnxruntime as ort

# Input pengujian
temperature = 28.5
humidity = 80.0

# 1. Prediksi menggunakan model Python
model = joblib.load("model_linear_regression.pkl")

input_data = pd.DataFrame([{
    "Temperature": temperature,
    "Humidity": humidity
}])

python_prediction = model.predict(input_data)[0]

# 2. Prediksi menggunakan model ONNX
session = ort.InferenceSession(
    "model.onnx",
    providers=["CPUExecutionProvider"]
)

input_name = session.get_inputs()[0].name

onnx_input = np.array(
    [[temperature, humidity]],
    dtype=np.float32
)

onnx_prediction = session.run(
    None,
    {input_name: onnx_input}
)[0][0][0]

# 3. Tampilkan perbandingan
print("=== HASIL PENGUJIAN ===")
print(f"Prediksi Python : {python_prediction:.4f}")
print(f"Prediksi ONNX   : {onnx_prediction:.4f}")
print(f"Selisih         : {abs(python_prediction - onnx_prediction):.8f}")