import XCTest

final class HomeUITests: XCTestCase {
    func testHomeShowsThreeActions() {
        let app = XCUIApplication()
        app.launch()
        let title = app.staticTexts["何を調べますか？"]
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        let photos = app.buttons["写真・動画を調べる"]
        if !photos.exists { app.swipeUp() }
        XCTAssertTrue(photos.waitForExistence(timeout: 5))
        let cloud = app.buttons["クラウドを調べる"]
        if !cloud.exists { app.swipeUp() }
        XCTAssertTrue(cloud.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["フォルダ・書類を調べる"].exists)
        XCTAssertTrue(app.staticTexts["調べるだけなので、写真やファイルは消えません。"].exists)
        cloud.tap()
        XCTAssertTrue(app.staticTexts["Googleドライブ：未接続"].waitForExistence(timeout: 5))
    }
}
