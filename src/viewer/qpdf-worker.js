// 各実行に専用のWorkerと仮想ファイルシステムを割り当て、終了時にパスワードごと破棄する。
// 利用者向けの文は呼び出し側で翻訳するため、失敗は error の符号("password" / "failed")で返す。
importScripts("../vendor/qpdf/qpdf.js");

self.onmessage = async ({ data: { id, bytes, password, owner, restrict } }) => {
  try {
    let invalidPassword = false;
    const qpdf = await Module({
      noInitialRun: true,
      locateFile: name => new URL("../vendor/qpdf/" + name, self.location.href).href,
      print() {},
      printErr(message) { if (/password/i.test(message)) { invalidPassword = true; } },
    });
    qpdf.FS.writeFile("input.pdf", bytes);
    let args = [];
    if (id === "protect") {
      const limits = [];
      if (restrict?.print) { limits.push("--print=none"); }
      if (restrict?.modify) { limits.push("--modify=none"); }
      if (restrict?.extract) { limits.push("--extract=n"); }
      // 制限を付けるのに権限パスワードが空なら、推測できない値にする(開くパスワードで制限を外せないように)
      const ownerPassword = owner || (limits.length ? crypto.randomUUID() + crypto.randomUUID() : password);
      args = ["--encrypt", password, ownerPassword, "256", ...limits, "--"];
    } else if (id === "unlock") {
      args = ["--password=" + password, "--decrypt"];
    } else if (id !== "repair") {
      throw new Error("failed");
    }
    const rc = qpdf.callMain(["input.pdf", ...args, "result.pdf"]);
    if (rc !== 0 && rc !== 3) {
      // 解除で失敗するのは、ほとんどがパスワード違い(壊れた PDF は修復で扱う)
      throw new Error(invalidPassword || id === "unlock" ? "password" : "failed");
    }
    const result = qpdf.FS.readFile("result.pdf");
    self.postMessage({ bytes: result, warning: rc === 3 }, [result.buffer]);
  } catch (e) { self.postMessage({ error: e.message === "password" ? "password" : "failed" }); }
};
