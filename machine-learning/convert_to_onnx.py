
import joblib
from skl2onnx import to_onnx
from skl2onnx.common.data_types import FloatTensorType

# Load model Linear Regression
model = joblib.load("model_linear_regression.pkl")

# Definisikan input: Temperature dan Humidity
initial_type = [
    ("float_input", FloatTensorType([None, 2]))
]

# Konversi model ke ONNX
onnx_model = to_onnx(
    model,
    initial_types=initial_type
)

# Simpan model ONNX
with open("model.onnx", "wb") as f:
    f.write(onnx_model.SerializeToString())

print("Konversi model berhasil!")
