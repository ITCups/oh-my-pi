<form>
<h2>Confirm completion {{kind}}</h2>
<p>Original task: {{originalTaskId}}</p>
<p>Scope: {{scopeId}}</p>
<h3>Before</h3><pre>{{before}}</pre>
<h3>After</h3><pre>{{after}}</pre>
<p>{{explanation}}</p>
<p>Approval permits only this exact correction or resume. It does not certify historical identity, pass validation, authorize child execution, or override a later Stop. Independently authorized implementation can continue without this approval.</p>
<label><input type="radio" name="decision" value="reject" checked>Keep the gate; do not approve</label>
<label><input type="radio" name="decision" value="approve">Approve this exact action</label>
<button type="submit">Confirm decision</button>
</form>
