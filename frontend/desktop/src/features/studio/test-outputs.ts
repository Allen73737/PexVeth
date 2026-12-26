/** What the tools really printed for small projects made for this, with folder names changed. */
export const VITEST = String.raw`{"numTotalTestSuites": 3, "testResults": [{"name": "C:/My shop/web/src/a.test.ts", "message": "", "assertionResults": [{"fullName": "sum works", "status": "passed", "failureMessages": []}, {"fullName": "sum later", "status": "skipped", "failureMessages": []}, {"fullName": "sum fails", "status": "failed", "failureMessages": ["AssertionError: expected 1 to be 2 // Object.is equality\n    at C:/My shop/web/src/a.test.ts:3:33"]}]}, {"name": "C:/My shop/web/src/b.test.ts", "message": "early", "assertionResults": []}]}`;

export const PYTEST = String.raw`F.sF.E                                                                   [100%]
==================================== ERRORS ====================================
_______________________ ERROR collecting tests/test_b.py _______________________
ImportError while importing test module '/work/py/tests/test_b.py'.
Hint: make sure your test modules/packages have valid Python names.
Traceback:
/usr/lib/python3/importlib/__init__.py:88: in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
tests/test_b.py:1: in <module>
    import nothere
E   ModuleNotFoundError: No module named 'nothere'
__________________________ ERROR at setup of test_err __________________________
tests/test_a.py:10: in broken
    def broken(): raise ValueError("boom")
                  ^^^^^^^^^^^^^^^^^^^^^^^^
E   ValueError: boom
=================================== FAILURES ===================================
________________________________ TestX.test_in _________________________________
tests/test_a.py:3: in test_in
    def test_in(self): assert 1 == 2
                       ^^^^^^^^^^^^^
E   assert 1 == 2
_________________________________ test_p[a b] __________________________________
tests/test_a.py:8: in test_p
    def test_p(v): assert v == "c"
                   ^^^^^^^^^^^^^^^
E   AssertionError: assert 'a b' == 'c'
E     
E     - c
E     + a b
==================================== PASSES ====================================
=========================== short test summary info ============================
PASSED tests/test_a.py::test_ok
PASSED tests/test_a.py::test_p[c]
SKIPPED [1] tests/test_a.py:5: later
ERROR tests/test_b.py
ERROR tests/test_a.py::test_err - ValueError: boom
FAILED tests/test_a.py::TestX::test_in - assert 1 == 2
FAILED tests/test_a.py::test_p[a b] - AssertionError: assert 'a b' == 'c'
2 failed, 2 passed, 1 skipped, 2 errors in 0.02s
`;

export const CARGO = String.raw`running 4 tests
test tests::later ... ignored
test tests::bad ... FAILED
test tests::good ... ok
test tests::boom - should panic ... ok

failures:

---- tests::bad stdout ----

thread 'tests::bad' (30916) panicked at src/lib.rs:8:5:
assertion ${"`"}left == right${"`"} failed
  left: 1
 right: 2
note: run with ${"`"}RUST_BACKTRACE=1${"`"} environment variable to display a backtrace


failures:
    tests::bad

test result: FAILED. 2 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s

error: test failed, to rerun pass ${"`"}--lib${"`"}
   Doc-tests x

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

error: 1 target failed:
    ${"`"}--lib${"`"}
`;

export const GO = String.raw`{"ImportPath":"ex.com/m/sub [ex.com/m/sub.test]","Action":"build-output","Output":"# ex.com/m/sub [ex.com/m/sub.test]\n"}
{"ImportPath":"ex.com/m/sub [ex.com/m/sub.test]","Action":"build-output","Output":"sub/b_test.go:5:28: undefined: nope\n"}
{"ImportPath":"ex.com/m/sub [ex.com/m/sub.test]","Action":"build-fail"}
{"Action":"start","Package":"ex.com/m"}
{"Action":"start","Package":"ex.com/m/sub"}
{"Action":"output","Package":"ex.com/m/sub","Output":"FAIL\tex.com/m/sub [build failed]\n","OutputType":"frame"}
{"Action":"fail","Package":"ex.com/m/sub","Elapsed":0,"FailedBuild":"ex.com/m/sub [ex.com/m/sub.test]"}
{"Action":"run","Package":"ex.com/m","Test":"TestGood"}
{"Action":"output","Package":"ex.com/m","Test":"TestGood","Output":"=== RUN   TestGood\n","OutputType":"frame"}
{"Action":"output","Package":"ex.com/m","Test":"TestGood","Output":"--- PASS: TestGood (0.00s)\n","OutputType":"frame"}
{"Action":"pass","Package":"ex.com/m","Test":"TestGood","Elapsed":0}
{"Action":"run","Package":"ex.com/m","Test":"TestBad"}
{"Action":"output","Package":"ex.com/m","Test":"TestBad","Output":"=== RUN   TestBad\n","OutputType":"frame"}
{"Action":"run","Package":"ex.com/m","Test":"TestBad/in"}
{"Action":"output","Package":"ex.com/m","Test":"TestBad/in","Output":"=== RUN   TestBad/in\n","OutputType":"frame"}
{"Action":"output","Package":"ex.com/m","Test":"TestBad/in","Output":"    a_test.go:7: want 2\n","OutputType":"error"}
{"Action":"output","Package":"ex.com/m","Test":"TestBad/in","Output":"--- FAIL: TestBad/in (0.00s)\n","OutputType":"frame"}
{"Action":"fail","Package":"ex.com/m","Test":"TestBad/in","Elapsed":0}
{"Action":"output","Package":"ex.com/m","Test":"TestBad","Output":"--- FAIL: TestBad (0.00s)\n","OutputType":"frame"}
{"Action":"fail","Package":"ex.com/m","Test":"TestBad","Elapsed":0}
{"Action":"output","Package":"ex.com/m","Output":"FAIL\n","OutputType":"frame"}
{"Action":"output","Package":"ex.com/m","Output":"FAIL\tex.com/m\t0.002s\n","OutputType":"frame"}
{"Action":"fail","Package":"ex.com/m","Elapsed":0.003}
`;
