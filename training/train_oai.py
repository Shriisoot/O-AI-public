#!/usr/bin/env python
# ════════════════════════════════════════════════════════════════════
# O-AI fine-tune — QLoRA training script (runs on a FREE GPU: Kaggle / Colab)
#
# It fine-tunes a small, strong open base model on your oai_train.jsonl so the
# result *is* O-AI — same identity, your persona/facts, and coding ability — then
# merges the adapter into a normal model folder you can convert to GGUF and load
# in the O-AI desktop app.
#
# Free-GPU friendly: the default base (Qwen2.5-1.5B-Instruct) trains on a Colab/
# Kaggle T4 in well under an hour. For a stronger coder, pass a 7B base on a bigger GPU.
#
#   pip install -U "transformers>=4.44" "trl>=0.9" "peft>=0.12" "bitsandbytes>=0.43" "accelerate>=0.33" datasets
#   python train_oai.py --data oai_train.jsonl --base Qwen/Qwen2.5-1.5B-Instruct --out oai-model
#
# Then convert the merged model in ./oai-model/merged to GGUF (see README) and copy
# the .gguf to your PC's O-AI models folder.
# ════════════════════════════════════════════════════════════════════
import argparse, os, json, torch
from datasets import load_dataset
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training, PeftModel
from trl import SFTTrainer, SFTConfig

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="oai_train.jsonl", help="chat-format JSONL from build_dataset.js")
    ap.add_argument("--base", default="Qwen/Qwen2.5-1.5B-Instruct", help="base model (Qwen2.5-Coder-7B-Instruct for a stronger coder on a bigger GPU)")
    ap.add_argument("--out", default="oai-model")
    ap.add_argument("--epochs", type=float, default=3.0)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--maxlen", type=int, default=2048)
    args = ap.parse_args()

    print(f"== Training O-AI ==\n base: {args.base}\n data: {args.data}\n out : {args.out}\n")

    tok = AutoTokenizer.from_pretrained(args.base, trust_remote_code=True)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    # 4-bit QLoRA — fits small/mid models on a free T4.
    bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                             bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
    model = AutoModelForCausalLM.from_pretrained(args.base, quantization_config=bnb,
                                                 device_map="auto", trust_remote_code=True)
    model = prepare_model_for_kbit_training(model)
    model.config.use_cache = False

    lora = LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
                      target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"])
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    ds = load_dataset("json", data_files=args.data, split="train")

    def fmt(ex):
        # render the chat with the base model's own template so it learns the right format
        return {"text": tok.apply_chat_template(ex["messages"], tokenize=False, add_generation_prompt=False)}
    ds = ds.map(fmt, remove_columns=ds.column_names)

    cfg = SFTConfig(output_dir=args.out, num_train_epochs=args.epochs, per_device_train_batch_size=2,
                    gradient_accumulation_steps=8, learning_rate=args.lr, lr_scheduler_type="cosine",
                    warmup_ratio=0.05, logging_steps=5, save_strategy="epoch", bf16=True,
                    max_seq_length=args.maxlen, packing=False, dataset_text_field="text", report_to="none")
    trainer = SFTTrainer(model=model, args=cfg, train_dataset=ds, tokenizer=tok)

    trainer.train()

    # save the LoRA adapter
    adapter_dir = os.path.join(args.out, "adapter")
    trainer.model.save_pretrained(adapter_dir); tok.save_pretrained(adapter_dir)
    print(f"\nSaved LoRA adapter → {adapter_dir}")

    # merge adapter into full fp16 weights so it converts cleanly to GGUF
    print("Merging adapter into base weights (fp16)…")
    del model, trainer; torch.cuda.empty_cache()
    base = AutoModelForCausalLM.from_pretrained(args.base, torch_dtype=torch.float16,
                                                device_map="cpu", trust_remote_code=True)
    merged = PeftModel.from_pretrained(base, adapter_dir).merge_and_unload()
    merged_dir = os.path.join(args.out, "merged")
    merged.save_pretrained(merged_dir, safe_serialization=True); tok.save_pretrained(merged_dir)
    print(f"\n✅ Done. Merged O-AI model → {merged_dir}")
    print("Next: convert ./%s/merged to GGUF and copy the .gguf to your PC (see training/README.md)." % args.out)

if __name__ == "__main__":
    main()
